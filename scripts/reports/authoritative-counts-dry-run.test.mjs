import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createReadOnlyFetch,
  parseArgs,
  resolveWindow,
  runDryRun,
} from './authoritative-counts-dry-run.mjs'
import {
  createFakeReportClient,
  createReportFixture,
  FIXTURE_WINDOW,
} from '../../supabase/functions/_shared/report-count-fixtures.mjs'

const script = resolve(dirname(fileURLToPath(import.meta.url)), 'authoritative-counts-dry-run.mjs')

test('fixture run reports totals with and without exclusions and no identities', async () => {
  const client = createFakeReportClient(createReportFixture())

  const result = await runDryRun(client, FIXTURE_WINDOW)

  assert.deepEqual(result.withoutExclusions.signups, { buyer: 8, creator: 2 })
  assert.deepEqual(result.withExclusions.signups, { buyer: 3, creator: 1 })
  assert.equal(result.withExclusions.interest, 3)
  assert.equal(result.removedByExclusion.buyerSignups, 5)
  assert.deepEqual(result.coverageNotes, ['2026-12-01-acquisition-audit'])
  assert.equal('detail' in result.excludedIdentities, false)
  assert.doesNotMatch(JSON.stringify(result), /@/)
})

test('the fixture CLI prints counts and exits 0', () => {
  const output = execFileSync(process.execPath, [script, '--fixture'], { encoding: 'utf8' })

  assert.match(output, /in-memory fixture, read-only/)
  assert.match(output, /Buyer signups\s+3\s+8/)
  assert.doesNotMatch(output, /@/)
})

test('live mode refuses to run without explicit credentials', () => {
  const env = { ...process.env }
  delete env.SUPABASE_URL
  delete env.SUPABASE_SERVICE_ROLE_KEY

  const result = spawnSync(process.execPath, [script, '--days', '7'], { encoding: 'utf8', env })

  assert.equal(result.status, 2)
  assert.match(result.stderr, /Refusing to run/)
})

test('the fetch guard rejects every non-read request before it is sent', async () => {
  const sent = []
  const guarded = createReadOnlyFetch(async (input, init) => {
    sent.push(init?.method ?? 'GET')
    return new Response('[]')
  })

  await guarded('https://example.invalid/rest/v1/user_buyers?select=id')
  await guarded('https://example.invalid/rest/v1/user_buyers', { method: 'head' })
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    await assert.rejects(() => guarded('https://example.invalid/rest/v1/x', { method }), /refused/)
  }
  await assert.rejects(
    () => guarded(new Request('https://example.invalid/functions/v1/funnel-report-cron', { method: 'POST' })),
    /refused/
  )
  assert.deepEqual(sent, ['GET', 'head'])
})

test('the script imports no delivery, report-run or edge-function entry code', () => {
  const source = readFileSync(script, 'utf8')
  const imports = [...source.matchAll(/from '([^']+)'|import\('([^']+)'\)/g)].map(m => m[1] ?? m[2])

  assert.deepEqual(imports.sort(), [
    '../../supabase/functions/_shared/report-authoritative-counts.ts',
    '../../supabase/functions/_shared/report-count-fixtures.mjs',
    '../../supabase/functions/_shared/report-coverage-notes.ts',
    '../../supabase/functions/_shared/report-exclusions.ts',
    '../../supabase/functions/_shared/reporting-window.ts',
    '@supabase/supabase-js',
  ])
  assert.doesNotMatch(source, /\.rpc\(|\.insert\(|\.update\(|\.delete\(|\.upsert\(|functions\/v1/)
})

test('window parsing', () => {
  const explicit = resolveWindow(parseArgs(['--start', '2026-11-30T08:00:00Z', '--end', '2026-12-07T08:00:00Z']))
  assert.equal(explicit.start.toISOString(), '2026-11-30T08:00:00.000Z')
  assert.equal(explicit.endExclusive.toISOString(), '2026-12-07T08:00:00.000Z')

  assert.throws(() => resolveWindow(parseArgs(['--start', '2026-12-07T08:00:00Z'])), /together/)
  assert.throws(
    () => resolveWindow(parseArgs(['--start', '2026-12-07T08:00:00Z', '--end', '2026-11-30T08:00:00Z'])),
    /start before end/
  )
  assert.throws(() => parseArgs(['--send']), /Unknown option/)
})
