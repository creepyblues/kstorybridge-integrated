/**
 * Shared helpers for the dashboard's Vercel edge functions.
 * Read-only: these only issue anonymous GETs against the public_titles view.
 */

export const PRODUCTION_HOST = 'dashboard.kstorybridge.com';

export interface PublicDataConfig {
  url: string;
  key: string;
}

export const getPublicDataConfig = (): PublicDataConfig | null => {
  const url = process.env.VITE_SUPABASE_URL;
  const key = process.env.VITE_SUPABASE_ANON_KEY;
  return url && key ? { url: url.replace(/\/+$/, ''), key } : null;
};

/** Public origin of the request, as visitors and crawlers see it. */
export const requestOrigin = (request: Request): string => {
  const url = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') || url.host;
  return `https://${host}`;
};

export const fetchPublicRows = async <T>(
  config: PublicDataConfig,
  query: string,
  timeoutMs = 4000
): Promise<T[]> => {
  const response = await fetch(`${config.url}/rest/v1/public_titles?${query}`, {
    headers: { apikey: config.key },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`public_titles ${response.status}`);
  const rows = (await response.json()) as unknown;
  return Array.isArray(rows) ? (rows as T[]) : [];
};
