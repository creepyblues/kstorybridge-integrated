/**
 * Builds the dashboard URL for a public title redirect
 * (kstorybridge.com/titles/:slug -> dashboard.kstorybridge.com/titles/:slug).
 *
 * The redirect crosses origins, so anything the dashboard needs must travel in
 * the URL. Only an explicit allowlist of attribution parameters is forwarded;
 * every other query parameter is dropped.
 */

const FORWARDED_PARAM_NAMES = new Set([
  // Click identifiers set by ad platforms
  'gclid',
  'gbraid',
  'wbraid',
  'dclid',
  'fbclid',
  'msclkid',
  'ttclid',
  'li_fat_id',
  // GA4 cross-domain linker
  '_gl',
]);

export const INTERNAL_TRAFFIC_PARAM = 'analytics_internal';

const isForwardedParam = (name: string): boolean =>
  name.startsWith('utm_') || FORWARDED_PARAM_NAMES.has(name);

export interface TitleRedirectInput {
  dashboardUrl: string;
  slug: string;
  /** `window.location.search` of the website request */
  search?: string;
  /** True when this browser is marked as internal traffic on the website */
  internalTraffic?: boolean;
}

export const buildDashboardTitleUrl = ({
  dashboardUrl,
  slug,
  search = '',
  internalTraffic = false,
}: TitleRedirectInput): string => {
  const incoming = new URLSearchParams(search);
  const forwarded = new URLSearchParams();

  incoming.forEach((value, name) => {
    if (isForwardedParam(name)) forwarded.append(name, value);
  });

  // localStorage is per-origin, so the website's internal marker cannot follow
  // the visitor to the dashboard unless it is carried in the URL.
  if (internalTraffic || incoming.get(INTERNAL_TRAFFIC_PARAM) === '1') {
    forwarded.set(INTERNAL_TRAFFIC_PARAM, '1');
  }

  const base = `${dashboardUrl.replace(/\/+$/, '')}/titles/${encodeURIComponent(slug)}`;
  const query = forwarded.toString();
  return query ? `${base}?${query}` : base;
};
