import { beforeEach, describe, expect, it } from 'vitest';
import {
  INTERNAL_TRAFFIC_STORAGE_KEY,
  resetBrowserInternalTrafficForTests,
  resolveBrowserInternalTraffic,
} from './internalTraffic';
import { resolveAnalyticsTrafficType } from './analytics';

const createStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
};

const throwingStorage = {
  getItem: () => {
    throw new Error('storage blocked');
  },
  setItem: () => {
    throw new Error('storage blocked');
  },
};

describe('resolveBrowserInternalTraffic', () => {
  beforeEach(() => {
    resetBrowserInternalTrafficForTests();
  });

  it('treats an unmarked browser as not internal', () => {
    expect(resolveBrowserInternalTraffic('', createStorage())).toBe(false);
    expect(resolveBrowserInternalTraffic('?utm_source=newsletter', createStorage())).toBe(false);
  });

  it('marks the browser on direct entry with ?analytics_internal=1', () => {
    const storage = createStorage();

    expect(resolveBrowserInternalTraffic('?analytics_internal=1', storage)).toBe(true);
    expect(storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBe('true');
  });

  it('recognises the marker alongside campaign parameters from the website redirect', () => {
    expect(
      resolveBrowserInternalTraffic(
        '?utm_source=internal_qa&utm_medium=test&analytics_internal=1',
        createStorage()
      )
    ).toBe(true);
  });

  it('only accepts the exact value 1', () => {
    expect(resolveBrowserInternalTraffic('?analytics_internal=true', createStorage())).toBe(false);
    expect(resolveBrowserInternalTraffic('?analytics_internal=0', createStorage())).toBe(false);
  });

  it('stays internal on later page loads without the parameter (signup, OAuth return)', () => {
    const storage = createStorage();
    resolveBrowserInternalTraffic('?analytics_internal=1', storage);

    // A full-page navigation (for example the OAuth round trip) reloads the module.
    resetBrowserInternalTrafficForTests();

    expect(resolveBrowserInternalTraffic('', storage)).toBe(true);
    expect(resolveBrowserInternalTraffic('?code=oauth-code', storage)).toBe(true);
  });

  it('is not cleared by a later URL that omits or negates the parameter', () => {
    const storage = createStorage();
    resolveBrowserInternalTraffic('?analytics_internal=1', storage);

    expect(resolveBrowserInternalTraffic('?analytics_internal=0', storage)).toBe(true);
  });

  it('falls back to memory for the current page load when storage throws', () => {
    expect(resolveBrowserInternalTraffic('?analytics_internal=1', throwingStorage)).toBe(true);
    // Client-side route change within the same page load, parameter gone.
    expect(resolveBrowserInternalTraffic('', throwingStorage)).toBe(true);
  });

  it('does not throw and reports not internal when storage is unavailable and unmarked', () => {
    expect(resolveBrowserInternalTraffic('', throwingStorage)).toBe(false);
    expect(resolveBrowserInternalTraffic('', null)).toBe(false);
  });

  it('does not treat the analytics_debug collection override as an internal marker', () => {
    const storage = createStorage();

    expect(resolveBrowserInternalTraffic('?analytics_debug=1', storage)).toBe(false);
    expect(storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
  });
});

describe('resolveAnalyticsTrafficType', () => {
  it('is external only when no signal marks the traffic internal', () => {
    expect(
      resolveAnalyticsTrafficType({ internalHost: false, internalBrowser: false })
    ).toBe('external');
    expect(
      resolveAnalyticsTrafficType({
        internalHost: false,
        internalBrowser: false,
        internalUser: false,
      })
    ).toBe('external');
  });

  it('keeps a marked browser internal after sign-in as an account without the metadata flag', () => {
    expect(
      resolveAnalyticsTrafficType({
        internalHost: false,
        internalBrowser: true,
        internalUser: false,
      })
    ).toBe('internal');
  });

  it('keeps a marked browser internal after sign-out', () => {
    expect(resolveAnalyticsTrafficType({ internalHost: false, internalBrowser: true })).toBe(
      'internal'
    );
  });

  it('still honours app_metadata and non-production hosts on an unmarked browser', () => {
    expect(
      resolveAnalyticsTrafficType({
        internalHost: false,
        internalBrowser: false,
        internalUser: true,
      })
    ).toBe('internal');
    expect(resolveAnalyticsTrafficType({ internalHost: true, internalBrowser: false })).toBe(
      'internal'
    );
  });
});
