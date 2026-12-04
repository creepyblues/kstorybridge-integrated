/**
 * Share-preview and search metadata for public title pages.
 *
 * Pure functions, shared by the edge functions in `apps/dashboard/api` (which
 * inject the tags into the HTML the server sends) and by the client (which keeps
 * the browser tab title in step). Link-preview scrapers do not run JavaScript, so
 * the tags must already be in the server response.
 *
 * Only columns from the anonymous-readable `public_titles` view are used.
 */

export const SITE_NAME = 'KStoryBridge';
export const DEFAULT_DESCRIPTION =
  'Where Korean Stories Meet Global Screens. Discover and license verified Korean IP.';
export const PUBLIC_TITLE_META_COLUMNS =
  'slug,title_name_en,title_name_kr,tagline,synopsis,title_image,genre,content_format';

const DESCRIPTION_MAX = 200;

export interface PublicTitleMetaSource {
  slug: string;
  title_name_en: string | null;
  title_name_kr: string | null;
  tagline: string | null;
  synopsis: string | null;
  title_image: string | null;
  genre?: string[] | string | null;
  content_format?: string | null;
}

export interface TitleMeta {
  title: string;
  description: string;
  url: string;
  image: string | null;
}

export const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** Cuts at a word boundary and adds an ellipsis when text is shortened. */
export const truncate = (value: string, max = DESCRIPTION_MAX): string => {
  const text = collapse(value);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
};

const isHttpUrl = (value: string | null | undefined): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value);

export const titlePagePath = (slug: string): string => `/titles/${encodeURIComponent(slug)}`;

export const pageTitleFor = (title: {
  title_name_en?: string | null;
  title_name_kr?: string | null;
}): string => {
  const name = collapse(title.title_name_en || title.title_name_kr || '');
  return name ? `${name} | ${SITE_NAME}` : SITE_NAME;
};

export const buildTitleMeta = (title: PublicTitleMetaSource, origin: string): TitleMeta => {
  const description = truncate(title.tagline || title.synopsis || DEFAULT_DESCRIPTION);
  return {
    title: pageTitleFor(title),
    description: description || DEFAULT_DESCRIPTION,
    url: `${origin.replace(/\/+$/, '')}${titlePagePath(title.slug)}`,
    image: isHttpUrl(title.title_image) ? title.title_image : null,
  };
};

export const renderMetaTags = (meta: TitleMeta): string => {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const url = escapeHtml(meta.url);
  const tags = [
    `<meta name="description" content="${description}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
  ];
  if (meta.image) {
    const image = escapeHtml(meta.image);
    tags.push(`<meta property="og:image" content="${image}" />`);
    tags.push(`<meta name="twitter:image" content="${image}" />`);
  }
  return tags.join('\n    ');
};

/** Tags the app shell ships with by default; they are replaced, not duplicated. */
const DEFAULT_TAG_PATTERNS = [
  /<meta\s+name="description"[^>]*>\s*/gi,
  /<meta\s+property="og:[^"]*"[^>]*>\s*/gi,
  /<meta\s+name="twitter:[^"]*"[^>]*>\s*/gi,
  /<link\s+rel="canonical"[^>]*>\s*/gi,
];

/**
 * Returns the app shell with its <title> and default share tags replaced by the
 * title's own. If the shell has no <head>, it is returned unchanged.
 */
export const injectTitleMeta = (shellHtml: string, meta: TitleMeta): string => {
  if (!/<\/head>/i.test(shellHtml)) return shellHtml;

  let html = shellHtml;
  for (const pattern of DEFAULT_TAG_PATTERNS) html = html.replace(pattern, '');

  const titleTag = `<title>${escapeHtml(meta.title)}</title>`;
  html = /<title>[\s\S]*?<\/title>/i.test(html)
    ? html.replace(/<title>[\s\S]*?<\/title>/i, titleTag)
    : html.replace(/<\/head>/i, `  ${titleTag}\n  </head>`);

  return html.replace(/<\/head>/i, `  ${renderMetaTags(meta)}\n  </head>`);
};

export interface SitemapEntry {
  path: string;
}

export const buildSitemapXml = (origin: string, entries: SitemapEntry[]): string => {
  const base = origin.replace(/\/+$/, '');
  const urls = entries
    .map(entry => `  <url><loc>${escapeHtml(`${base}${entry.path}`)}</loc></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
};
