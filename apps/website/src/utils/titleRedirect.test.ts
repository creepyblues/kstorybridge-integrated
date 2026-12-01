import { describe, expect, it } from 'vitest';
import { buildDashboardTitleUrl } from './titleRedirect';

const dashboardUrl = 'https://dashboard.kstorybridge.com';

describe('buildDashboardTitleUrl', () => {
  it('redirects to the dashboard title page when there is no query string', () => {
    expect(buildDashboardTitleUrl({ dashboardUrl, slug: 'the-butterfly-girl' })).toBe(
      'https://dashboard.kstorybridge.com/titles/the-butterfly-girl'
    );
  });

  it('preserves campaign parameters across the redirect', () => {
    const url = new URL(
      buildDashboardTitleUrl({
        dashboardUrl,
        slug: 'the-butterfly-girl',
        search: '?utm_source=newsletter&utm_medium=email&utm_campaign=2026-12-pilot&utm_content=a&utm_term=b',
      })
    );

    expect(url.pathname).toBe('/titles/the-butterfly-girl');
    expect(url.searchParams.get('utm_source')).toBe('newsletter');
    expect(url.searchParams.get('utm_medium')).toBe('email');
    expect(url.searchParams.get('utm_campaign')).toBe('2026-12-pilot');
    expect(url.searchParams.get('utm_content')).toBe('a');
    expect(url.searchParams.get('utm_term')).toBe('b');
  });

  it('preserves ad click identifiers and the GA cross-domain linker', () => {
    const url = new URL(
      buildDashboardTitleUrl({
        dashboardUrl,
        slug: 'evergreen',
        search: '?gclid=abc&fbclid=def&_gl=1*xyz',
      })
    );

    expect(url.searchParams.get('gclid')).toBe('abc');
    expect(url.searchParams.get('fbclid')).toBe('def');
    expect(url.searchParams.get('_gl')).toBe('1*xyz');
  });

  it('drops parameters that are not on the attribution allowlist', () => {
    const url = new URL(
      buildDashboardTitleUrl({
        dashboardUrl,
        slug: 'evergreen',
        search: '?utm_source=x&analytics_debug=1&title_redirect=123&redirect=https://evil.example',
      })
    );

    expect([...url.searchParams.keys()]).toEqual(['utm_source']);
  });

  it('keeps values with special characters intact', () => {
    const url = new URL(
      buildDashboardTitleUrl({
        dashboardUrl,
        slug: 'evergreen',
        search: '?utm_campaign=spring%20launch%20%26%20more',
      })
    );

    expect(url.searchParams.get('utm_campaign')).toBe('spring launch & more');
  });

  it('carries the internal marker only when the hosts cannot share the marker cookie', () => {
    const url = new URL(
      buildDashboardTitleUrl({ dashboardUrl, slug: 'evergreen', carryInternalMarker: true })
    );

    expect(url.searchParams.get('analytics_internal')).toBe('1');
  });

  it('never forwards a marker parameter from the incoming URL', () => {
    const url = new URL(
      buildDashboardTitleUrl({
        dashboardUrl,
        slug: 'evergreen',
        search: '?analytics_internal=1&utm_source=internal_qa',
      })
    );

    expect(url.searchParams.has('analytics_internal')).toBe(false);
    expect(url.searchParams.get('utm_source')).toBe('internal_qa');
  });

  it('builds a clean, shareable URL for catalog links', () => {
    expect(buildDashboardTitleUrl({ dashboardUrl, slug: 'evergreen' })).toBe(
      'https://dashboard.kstorybridge.com/titles/evergreen'
    );
  });

  it('encodes the slug and tolerates a trailing slash on the dashboard URL', () => {
    expect(
      buildDashboardTitleUrl({ dashboardUrl: `${dashboardUrl}/`, slug: 'a b/c' })
    ).toBe('https://dashboard.kstorybridge.com/titles/a%20b%2Fc');
  });
});
