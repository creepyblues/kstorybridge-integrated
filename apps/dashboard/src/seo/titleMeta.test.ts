import { describe, expect, it } from 'vitest';
import {
  buildSitemapXml,
  buildTitleMeta,
  escapeHtml,
  injectTitleMeta,
  pageTitleFor,
  titlePagePath,
  truncate,
} from './titleMeta';

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>KStoryBridge Dashboard</title>
    <meta name="description" content="Default description." />
    <meta property="og:title" content="KStoryBridge" />
    <meta property="og:description" content="Default description." />
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
  </head>
  <body><div id="root"></div></body>
</html>`;

const title = {
  slug: 'the-butterfly-girl',
  title_name_en: 'The Butterfly Girl',
  title_name_kr: '나비 소녀',
  tagline: 'A girl who sees the dead must solve her own murder.',
  synopsis: 'Long synopsis.',
  title_image: 'https://cdn.example.com/covers/butterfly.jpg',
};
const origin = 'https://dashboard.kstorybridge.com';

describe('buildTitleMeta', () => {
  it('uses the English name, tagline, cover and canonical title URL', () => {
    expect(buildTitleMeta(title, origin)).toEqual({
      title: 'The Butterfly Girl | KStoryBridge',
      description: 'A girl who sees the dead must solve her own murder.',
      url: 'https://dashboard.kstorybridge.com/titles/the-butterfly-girl',
      image: 'https://cdn.example.com/covers/butterfly.jpg',
    });
  });

  it('falls back to the Korean name, then the synopsis, then the site default', () => {
    const meta = buildTitleMeta({ ...title, title_name_en: null, tagline: null }, origin);
    expect(meta.title).toBe('나비 소녀 | KStoryBridge');
    expect(meta.description).toBe('Long synopsis.');

    const bare = buildTitleMeta(
      { ...title, title_name_en: null, title_name_kr: null, tagline: null, synopsis: null },
      origin
    );
    expect(bare.title).toBe('KStoryBridge');
    expect(bare.description).toMatch(/Korean Stories/);
  });

  it('omits an image that is missing or not an http(s) URL', () => {
    expect(buildTitleMeta({ ...title, title_image: null }, origin).image).toBeNull();
    expect(buildTitleMeta({ ...title, title_image: 'javascript:alert(1)' }, origin).image).toBeNull();
    expect(buildTitleMeta({ ...title, title_image: '/relative.jpg' }, origin).image).toBeNull();
  });

  it('shortens a long synopsis at a word boundary', () => {
    const long = 'word '.repeat(100);
    const { description } = buildTitleMeta({ ...title, tagline: null, synopsis: long }, origin);
    expect(description.length).toBeLessThanOrEqual(200);
    expect(description.endsWith('…')).toBe(true);
    expect(description).not.toMatch(/\s…$/);
  });

  it('encodes the slug and ignores a trailing slash on the origin', () => {
    expect(buildTitleMeta({ ...title, slug: 'a b/c' }, `${origin}/`).url).toBe(
      'https://dashboard.kstorybridge.com/titles/a%20b%2Fc'
    );
    expect(titlePagePath('reunion-1')).toBe('/titles/reunion-1');
  });
});

describe('injectTitleMeta', () => {
  const html = injectTitleMeta(SHELL, buildTitleMeta(title, origin));

  it('replaces the page title', () => {
    expect(html).toContain('<title>The Butterfly Girl | KStoryBridge</title>');
    expect(html).not.toContain('<title>KStoryBridge Dashboard</title>');
    expect(html.match(/<title>/g)).toHaveLength(1);
  });

  it('adds description, canonical, Open Graph and Twitter tags inside <head>', () => {
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('<meta name="description" content="A girl who sees the dead must solve her own murder." />');
    expect(head).toContain('<link rel="canonical" href="https://dashboard.kstorybridge.com/titles/the-butterfly-girl" />');
    expect(head).toContain('<meta property="og:title" content="The Butterfly Girl | KStoryBridge" />');
    expect(head).toContain('<meta property="og:url" content="https://dashboard.kstorybridge.com/titles/the-butterfly-girl" />');
    expect(head).toContain('<meta property="og:image" content="https://cdn.example.com/covers/butterfly.jpg" />');
    expect(head).toContain('<meta name="twitter:card" content="summary" />');
  });

  it('replaces the shell defaults instead of duplicating them', () => {
    expect(html).not.toContain('Default description.');
    expect(html.match(/name="description"/g)).toHaveLength(1);
    expect(html.match(/property="og:title"/g)).toHaveLength(1);
    expect(html.match(/property="og:description"/g)).toHaveLength(1);
  });

  it('leaves the rest of the shell intact so the app still boots', () => {
    expect(html).toContain('<script type="module" crossorigin src="/assets/index-abc.js"></script>');
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<meta charset="UTF-8" />');
  });

  it('escapes title data so it cannot break out of the tags', () => {
    const hostile = buildTitleMeta(
      {
        ...title,
        title_name_en: '</title><script>alert(1)</script>',
        tagline: '"><img src=x onerror=alert(1)>',
        title_image: 'https://cdn.example.com/a.jpg?x="><script>',
      },
      origin
    );
    const out = injectTitleMeta(SHELL, hostile);
    expect(out).not.toContain('<script>alert(1)</script>');
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;/title&gt;&lt;script&gt;');
    expect(out.match(/<script/g)).toHaveLength(1); // only the app bundle
  });

  it('omits image tags when there is no usable image', () => {
    const out = injectTitleMeta(SHELL, buildTitleMeta({ ...title, title_image: null }, origin));
    expect(out).not.toContain('og:image');
    expect(out).not.toContain('twitter:image');
  });

  it('returns a shell without a <head> unchanged', () => {
    expect(injectTitleMeta('<div>not html</div>', buildTitleMeta(title, origin))).toBe('<div>not html</div>');
  });
});

describe('helpers', () => {
  it('escapes HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;'
    );
  });

  it('collapses whitespace and leaves short text alone', () => {
    expect(truncate('  a\n\n b   c ')).toBe('a b c');
  });

  it('builds the tab title used by the client', () => {
    expect(pageTitleFor({ title_name_en: 'Evergreen', title_name_kr: null })).toBe('Evergreen | KStoryBridge');
  });
});

describe('buildSitemapXml', () => {
  it('lists each path as an absolute, escaped URL', () => {
    const xml = buildSitemapXml(`${origin}/`, [{ path: '/titles/evergreen' }, { path: '/titles/a&b' }]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://dashboard.kstorybridge.com/titles/evergreen</loc>');
    expect(xml).toContain('<loc>https://dashboard.kstorybridge.com/titles/a&amp;b</loc>');
    expect(xml.match(/<url>/g)).toHaveLength(2);
  });
});
