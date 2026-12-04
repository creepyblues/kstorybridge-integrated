import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import titlePage from '../../api/title-page';
import sitemap from '../../api/sitemap';

const SHELL = '<!doctype html><html><head><title>KStoryBridge Dashboard</title></head><body><div id="root"></div></body></html>';
const ORIGIN = 'https://dashboard.kstorybridge.com';
const row = {
  slug: 'evergreen',
  title_name_en: 'Evergreen',
  title_name_kr: null,
  tagline: 'A quiet romance.',
  synopsis: null,
  title_image: 'https://cdn.example.com/evergreen.jpg',
};

type Route = (url: URL, init?: RequestInit) => Response | Promise<Response>;
const calls: Array<{ url: string; method: string; apikey: string | null }> = [];

const mockFetch = (route: Route) => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init?.headers);
    calls.push({ url: url.href, method: init?.method ?? 'GET', apikey: headers.get('apikey') });
    return route(url, init);
  });
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv('VITE_SUPABASE_URL', 'https://project.supabase.co');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'public-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('title-page edge function', () => {
  it('serves the shell with the title metadata injected', async () => {
    mockFetch(url => (url.hostname === 'project.supabase.co' ? json([row]) : new Response(SHELL)));

    const response = await titlePage(new Request(`${ORIGIN}/api/title-page?slug=evergreen`));
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(response.headers.get('x-title-meta')).toBe('injected');
    expect(html).toContain('<title>Evergreen | KStoryBridge</title>');
    expect(html).toContain(`<meta property="og:url" content="${ORIGIN}/titles/evergreen" />`);
    expect(html).toContain('<div id="root"></div>');
  });

  it('reads only the public view, anonymously, with GET', async () => {
    mockFetch(url => (url.hostname === 'project.supabase.co' ? json([row]) : new Response(SHELL)));

    await titlePage(new Request(`${ORIGIN}/api/title-page?slug=evergreen`));

    const data = calls.filter(call => call.url.includes('supabase.co'));
    expect(data).toHaveLength(1);
    expect(data[0].method).toBe('GET');
    expect(data[0].apikey).toBe('public-key');
    expect(new URL(data[0].url).pathname).toBe('/rest/v1/public_titles');
    expect(decodeURIComponent(data[0].url)).toContain('slug=eq.evergreen');
  });

  it('encodes the slug so it cannot alter the data query', async () => {
    mockFetch(url => (url.hostname === 'project.supabase.co' ? json([]) : new Response(SHELL)));

    await titlePage(new Request(`${ORIGIN}/api/title-page?slug=${encodeURIComponent('x&select=*&or=(a.eq.1)')}`));

    const query = new URL(calls.find(call => call.url.includes('supabase.co'))!.url).searchParams;
    expect(query.get('slug')).toBe('eq.x&select=*&or=(a.eq.1)');
    expect(query.getAll('select')).toHaveLength(1);
    expect(query.has('or')).toBe(false);
  });

  it('takes the slug from the path when the rewrite passes none', async () => {
    mockFetch(url => (url.hostname === 'project.supabase.co' ? json([row]) : new Response(SHELL)));

    const response = await titlePage(new Request(`${ORIGIN}/titles/evergreen`));

    expect(response.headers.get('x-title-meta')).toBe('injected');
  });

  it.each([
    ['an unknown slug', () => json([])],
    ['a data error', () => json({ message: 'boom' }, 500)],
    ['a network failure', () => Promise.reject(new Error('offline'))],
  ])('serves the unmodified shell on %s', async (_label, dataResponse) => {
    mockFetch(url => (url.hostname === 'project.supabase.co' ? dataResponse() : new Response(SHELL)));

    const response = await titlePage(new Request(`${ORIGIN}/api/title-page?slug=missing`));

    expect(response.status).toBe(200);
    expect(response.headers.get('x-title-meta')).toBe('default');
    expect(await response.text()).toBe(SHELL);
  });

  it('serves the unmodified shell when the data config is missing', async () => {
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', '');
    mockFetch(() => new Response(SHELL));

    const response = await titlePage(new Request(`${ORIGIN}/api/title-page?slug=evergreen`));

    expect(await response.text()).toBe(SHELL);
    expect(calls.some(call => call.url.includes('supabase.co'))).toBe(false);
  });

  it('falls back to / for the shell, and answers 503 without caching if neither loads', async () => {
    mockFetch(url => {
      if (url.hostname === 'project.supabase.co') return json([row]);
      return url.pathname === '/' ? new Response(SHELL) : new Response('nope', { status: 404 });
    });
    const viaRoot = await titlePage(new Request(`${ORIGIN}/api/title-page?slug=evergreen`));
    expect(viaRoot.status).toBe(200);
    expect(await viaRoot.text()).toContain('<title>Evergreen | KStoryBridge</title>');

    mockFetch(url => (url.hostname === 'project.supabase.co' ? json([row]) : new Response('nope', { status: 500 })));
    const down = await titlePage(new Request(`${ORIGIN}/api/title-page?slug=evergreen`));
    expect(down.status).toBe(503);
    expect(down.headers.get('cache-control')).toBe('no-store');
  });
});

describe('sitemap edge function', () => {
  it('lists every public title page as XML', async () => {
    mockFetch(() => json([{ slug: 'evergreen' }, { slug: 'reunion-1' }, { slug: null }]));

    const response = await sitemap(new Request(`${ORIGIN}/sitemap.xml`));
    const xml = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/xml');
    expect(xml).toContain(`<loc>${ORIGIN}/titles/evergreen</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/titles/reunion-1</loc>`);
    expect(xml.match(/<url>/g)).toHaveLength(2);
  });

  it('pages through more than one batch of titles', async () => {
    mockFetch(url => {
      const offset = Number(url.searchParams.get('offset'));
      return json(offset === 0 ? Array.from({ length: 1000 }, (_, i) => ({ slug: `t-${i}` })) : [{ slug: 'last' }]);
    });

    const xml = await (await sitemap(new Request(`${ORIGIN}/sitemap.xml`))).text();

    expect(xml.match(/<url>/g)).toHaveLength(1001);
    expect(calls).toHaveLength(2);
  });

  it('answers 503 rather than publishing a partial sitemap', async () => {
    mockFetch(url => (Number(url.searchParams.get('offset')) === 0
      ? json(Array.from({ length: 1000 }, (_, i) => ({ slug: `t-${i}` })))
      : json({ message: 'boom' }, 500)));

    const response = await sitemap(new Request(`${ORIGIN}/sitemap.xml`));

    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('<url>');
  });

  it('answers 503 when the data config is missing', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', '');
    mockFetch(() => json([]));

    expect((await sitemap(new Request(`${ORIGIN}/sitemap.xml`))).status).toBe(503);
  });
});
