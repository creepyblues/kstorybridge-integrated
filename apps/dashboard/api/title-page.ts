/**
 * Serves /titles/:slug (via the rewrite in vercel.json).
 *
 * Returns the normal app shell with the title's own <title>, description and
 * share-preview tags injected, so search engines and link-preview scrapers that
 * do not run JavaScript still see them. The React app then boots as usual.
 *
 * It must never make the page worse: on any failure (unknown slug, data
 * unavailable, missing config) it serves the unmodified shell.
 */

import {
  PUBLIC_TITLE_META_COLUMNS,
  buildTitleMeta,
  injectTitleMeta,
  type PublicTitleMetaSource,
} from '../src/seo/titleMeta';
import { fetchPublicRows, getPublicDataConfig, requestOrigin } from './_shared';

export const config = { runtime: 'edge' };

const slugFrom = (request: Request): string | null => {
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get('slug');
  if (fromQuery) return fromQuery;
  const match = url.pathname.match(/^\/titles\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

const loadShell = async (request: Request): Promise<string> => {
  // Forward cookies so protected preview deployments can read their own shell.
  const cookie = request.headers.get('cookie');
  const headers = cookie ? { cookie } : undefined;
  // `/` is rewritten to the same shell; it is the fallback if `/index.html` fails.
  for (const path of ['/index.html', '/']) {
    try {
      const response = await fetch(new URL(path, request.url), { headers });
      if (response.ok) return await response.text();
    } catch {
      // try the next path
    }
  }
  throw new Error('app shell unavailable');
};

const loadTitle = async (slug: string): Promise<PublicTitleMetaSource | null> => {
  const data = getPublicDataConfig();
  if (!data) return null;
  const rows = await fetchPublicRows<PublicTitleMetaSource>(
    data,
    `select=${PUBLIC_TITLE_META_COLUMNS}&slug=eq.${encodeURIComponent(slug)}&limit=1`
  );
  return rows[0] ?? null;
};

export default async function handler(request: Request): Promise<Response> {
  const slug = slugFrom(request);
  let shell: string;
  let title: PublicTitleMetaSource | null;
  try {
    [shell, title] = await Promise.all([
      loadShell(request),
      slug ? loadTitle(slug).catch(() => null) : Promise.resolve(null),
    ]);
  } catch {
    return new Response('Temporarily unavailable. Please reload.', {
      status: 503,
      headers: { 'retry-after': '5', 'cache-control': 'no-store' },
    });
  }

  const html = title ? injectTitleMeta(shell, buildTitleMeta(title, requestOrigin(request))) : shell;

  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // Short edge cache; a title edit shows up in previews within minutes.
      'cache-control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600',
      'x-title-meta': title ? 'injected' : 'default',
    },
  });
}
