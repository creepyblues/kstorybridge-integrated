/**
 * Builds the dashboard URL for a public title redirect
 * (kstorybridge.com/titles/:slug -> dashboard.kstorybridge.com/titles/:slug).
 *
 * Used by the /titles/:slug redirect (which forwards the visitor's campaign
 * parameters) and by catalog cards (which link to the clean URL). Only an
 * explicit allowlist of attribution parameters is ever forwarded; every other
 * query parameter is dropped.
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
  /**
   * True only when the internal-traffic marker has to travel in the URL because
   * the two hosts cannot share the marker cookie (localhost, preview hosts).
   * On production hosts the cookie carries it and links stay clean.
   */
  carryInternalMarker?: boolean;
}

export const buildDashboardTitleUrl = ({
  dashboardUrl,
  slug,
  search = '',
  carryInternalMarker = false,
}: TitleRedirectInput): string => {
  const incoming = new URLSearchParams(search);
  const forwarded = new URLSearchParams();

  incoming.forEach((value, name) => {
    if (isForwardedParam(name)) forwarded.append(name, value);
  });

  // The dashboard consumes this parameter and removes it from its address bar.
  if (carryInternalMarker) {
    forwarded.set(INTERNAL_TRAFFIC_PARAM, '1');
  }

  const base = `${dashboardUrl.replace(/\/+$/, '')}/titles/${encodeURIComponent(slug)}`;
  const query = forwarded.toString();
  return query ? `${base}?${query}` : base;
};
