#!/usr/bin/env node
/**
 * Anonymous producer-catalog smoke check (read-only).
 *
 * Sends the same GET the marketing site sends for the /producers catalog, as an
 * anonymous visitor, and verifies:
 *   1. the featured catalog request succeeds and returns usable titles;
 *   2. the raw `titles` table is still NOT readable anonymously (the catalog
 *      must work through `public_titles`, never by re-opening private data).
 *
 * It only issues GET requests with the site's public (publishable) key. It
 * writes nothing and calls no edge function.
 *
 * Usage:
 *   node scripts/smoke/anonymous-catalog-smoke.mjs            # production project
 *   node scripts/smoke/anonymous-catalog-smoke.mjs --json     # machine-readable
 *   SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... node scripts/smoke/anonymous-catalog-smoke.mjs
 *
 * Exit code 0 = all checks passed, 1 = a check failed, 2 = could not run.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN_TITLES = Number(process.env.SMOKE_MIN_TITLES ?? 6); // the grid shows 6
const TIMEOUT_MS = 15_000;
const asJson = process.argv.includes('--json');

const fail = (code, message) => {
  console.error(message);
  process.exit(code);
};

/** Read the public client config and the exact select the site uses from source. */
function loadSiteConfig() {
  const client = readFileSync(
    resolve(repoRoot, 'apps/website/src/integrations/supabase/client.ts'),
    'utf8'
  );
  const service = readFileSync(
    resolve(repoRoot, 'apps/website/src/services/featuredService.ts'),
    'utf8'
  );

  const url = process.env.SUPABASE_URL ?? client.match(/SUPABASE_URL\s*=\s*"([^"]+)"/)?.[1];
  const key =
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    client.match(/SUPABASE_PUBLISHABLE_KEY\s*=\s*"([^"]+)"/)?.[1];
  const columnsBlock = service.match(/PUBLIC_FEATURED_TITLE_COLUMNS\s*=\s*\[([^\]]+)\]/)?.[1];
  const columns = columnsBlock?.match(/'([a-z_]+)'/g)?.map(name => name.slice(1, -1));

  if (!url || !key) fail(2, 'Could not determine the Supabase URL or publishable key.');
  if (!columns?.length) {
    fail(2, 'Could not read PUBLIC_FEATURED_TITLE_COLUMNS from featuredService.ts.');
  }
  if (/service_role|^sb_secret_/.test(key)) {
    fail(2, 'Refusing to run: this check must use the public key, not a privileged key.');
  }

  return { url, key, select: `id,titles:public_titles(${columns.join(',')})` };
}

async function get(url, key, path) {
  const started = Date.now();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method: 'GET',
    headers: { apikey: key },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text.slice(0, 300);
  }
  return { status: response.status, body, ms: Date.now() - started };
}

const describeError = body =>
  body && typeof body === 'object' && !Array.isArray(body)
    ? [body.code, body.message, body.hint].filter(Boolean).join(' | ')
    : String(body).slice(0, 300);

async function main() {
  const { url, key, select } = loadSiteConfig();
  const checks = [];
  const record = (name, ok, detail, fix) => checks.push({ name, ok, detail, ...(ok ? {} : { fix }) });

  // 1. The catalog request the site makes.
  const catalogPath = `featured?select=${select}&order=created_at.desc`;
  let catalog;
  try {
    catalog = await get(url, key, catalogPath);
  } catch (error) {
    record('catalog request', false, `Network error: ${error.message}`, 'Check connectivity and the Supabase project status.');
  }

  if (catalog) {
    const okStatus = catalog.status === 200 && Array.isArray(catalog.body);
    record(
      'catalog request returns 200',
      okStatus,
      okStatus
        ? `HTTP 200 in ${catalog.ms} ms, ${catalog.body.length} featured rows`
        : `HTTP ${catalog.status}: ${describeError(catalog.body)}`,
      catalog.status === 401 || catalog.status === 403
        ? 'Anonymous read was denied. Check that `featured` has an anon SELECT policy and that `public_titles` is granted to anon. Do NOT grant anon SELECT on `titles`.'
        : 'Check that `public_titles` still exposes every column in PUBLIC_FEATURED_TITLE_COLUMNS and that PostgREST can relate `featured` to it.'
    );

    if (okStatus) {
      const rows = catalog.body;
      const withTitle = rows.filter(row => row.titles);
      const usable = withTitle.filter(
        row => row.titles.slug && row.titles.title_image && (row.titles.title_name_en || row.titles.title_name_kr)
      );
      const missing = withTitle
        .filter(row => !usable.includes(row))
        .slice(0, 5)
        .map(row => `${row.titles.title_id} (slug=${row.titles.slug ?? 'null'}, image=${row.titles.title_image ? 'yes' : 'no'})`);

      record(
        `at least ${MIN_TITLES} featured titles are displayable`,
        usable.length >= MIN_TITLES,
        `${usable.length} displayable of ${rows.length} featured rows (${rows.length - withTitle.length} without a visible title)` +
          (missing.length ? `; incomplete examples: ${missing.join(', ')}` : ''),
        'The catalog would render empty or thin. Check the `featured` rows and that their titles have a slug, name and cover image.'
      );

      // Spot-check that one cover image is actually reachable.
      if (usable.length) {
        const sample = usable[0].titles;
        try {
          const image = await fetch(sample.title_image, {
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          record(
            'a sample cover image loads',
            image.ok,
            `HTTP ${image.status} for "${sample.title_name_en ?? sample.title_name_kr}" (${sample.slug})`,
            'Cover images are filtered out when they fail to load; check image hosting.'
          );
        } catch (error) {
          record('a sample cover image loads', false, `Network error: ${error.message}`, 'Check image hosting.');
        }
      }
    }
  }

  // 2. Guard: private title data must stay closed to anonymous visitors.
  try {
    const raw = await get(url, key, 'titles?select=title_id&limit=1');
    const denied = raw.status === 401 || raw.status === 403;
    record(
      'raw `titles` table is not readable anonymously',
      denied,
      denied
        ? `HTTP ${raw.status} (${describeError(raw.body).split(' | ')[0] || 'denied'})`
        : `HTTP ${raw.status}: anonymous read of public.titles was NOT denied`,
      'Private title data may be exposed. Review grants and RLS on public.titles immediately.'
    );
  } catch (error) {
    record('raw `titles` table is not readable anonymously', false, `Network error: ${error.message}`, 'Re-run when connectivity is restored.');
  }

  const ok = checks.every(check => check.ok);
  if (asJson) {
    console.log(JSON.stringify({ ok, project: url, checkedAt: new Date().toISOString(), checks }, null, 2));
  } else {
    console.log(`Anonymous catalog smoke check — ${url}`);
    for (const check of checks) {
      console.log(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name}\n      ${check.detail}`);
      if (!check.ok) console.log(`      Fix: ${check.fix}`);
    }
    console.log(ok ? '\nAll checks passed.' : '\nOne or more checks FAILED.');
  }
  process.exit(ok ? 0 : 1);
}

main().catch(error => fail(2, `Smoke check could not run: ${error.stack ?? error}`));
