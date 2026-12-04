/**
 * Serves /sitemap.xml (via the rewrite in vercel.json): every public title
 * page, read from the anonymous-readable public_titles view at request time.
 */

import { buildSitemapXml, titlePagePath, type SitemapEntry } from '../src/seo/titleMeta';
import { fetchPublicRows, getPublicDataConfig, requestOrigin } from './_shared';

export const config = { runtime: 'edge' };

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;

export default async function handler(request: Request): Promise<Response> {
  const data = getPublicDataConfig();
  if (!data) return new Response('Sitemap unavailable', { status: 503 });

  const entries: SitemapEntry[] = [];
  try {
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const rows = await fetchPublicRows<{ slug: string | null }>(
        data,
        `select=slug&order=slug.asc&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
        8000
      );
      for (const row of rows) if (row.slug) entries.push({ path: titlePagePath(row.slug) });
      if (rows.length < PAGE_SIZE) break;
    }
  } catch {
    // A partial or empty sitemap would tell crawlers pages are gone; fail instead.
    return new Response('Sitemap temporarily unavailable', {
      status: 503,
      headers: { 'retry-after': '600' },
    });
  }

  return new Response(buildSitemapXml(requestOrigin(request), entries), {
    status: 200,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400',
    },
  });
}
