import { beforeEach, describe, expect, it } from 'vitest';
import {
  INTERNAL_TRAFFIC_STORAGE_KEY,
  buildInternalTrafficCookie,
  isSharedMarkerHost,
  resetBrowserInternalTrafficForTests,
  resolveBrowserInternalTraffic,
  stripInternalTrafficParam,
  type MarkerAddressBar,
  type MarkerCookieJar,
} from './internalTraffic';
import { resolveAnalyticsTrafficType } from './analytics';

const ORIGIN = 'https://dashboard.kstorybridge.com';
const COOKIE = 'ksb_internal_analytics_traffic';

const createStorage = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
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
  removeItem: () => {
    throw new Error('storage blocked');
  },
};

// Behaves like document.cookie: assignment sets one cookie, reads list name=value pairs.
const createCookieJar = (initial: Record<string, string> = {}) => {
  const values = new Map(Object.entries(initial));
  const writes: string[] = [];
  const jar: MarkerCookieJar & { writes: string[] } = {
    writes,
    get cookie() {
      return [...values.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    set cookie(value: string) {
      writes.push(value);
      const [pair] = value.split(';');
      const [name, cookieValue] = pair.split('=');
      values.set(name.trim(), cookieValue);
    },
  };
  return jar;
};

const throwingCookieJar: MarkerCookieJar = {
  get cookie(): string {
    throw new Error('cookies blocked');
  },
  set cookie(_value: string) {
    throw new Error('cookies blocked');
  },
};

const createAddressBar = (pathAndQuery: string): MarkerAddressBar => {
  const bar = {
    href: `${ORIGIN}${pathAndQuery}`,
    replace(url: string) {
      bar.href = url;
    },
  };
  return bar;
};

interface Browser {
  storage: ReturnType<typeof createStorage> | typeof throwingStorage | null;
  cookieJar: MarkerCookieJar | null;
}

const createBrowser = (): Browser & {
  storage: ReturnType<typeof createStorage>;
  cookieJar: ReturnType<typeof createCookieJar>;
} => ({ storage: createStorage(), cookieJar: createCookieJar() });

/** Simulates a full page load of `pathAndQuery` in the given browser. */
const load = (browser: Browser, pathAndQuery = '/', hostname = 'dashboard.kstorybridge.com') => {
  resetBrowserInternalTrafficForTests();
  const addressBar = createAddressBar(pathAndQuery);
  const internal = resolveBrowserInternalTraffic({ ...browser, addressBar, hostname });
  return { internal, addressBar, finalUrl: addressBar.href.slice(ORIGIN.length) };
};

describe('resolveBrowserInternalTraffic', () => {
  beforeEach(() => {
    resetBrowserInternalTrafficForTests();
  });

  it('treats an unmarked browser as not internal and writes nothing', () => {
    const browser = createBrowser();

    expect(load(browser, '/').internal).toBe(false);
    expect(load(browser, '/trial?utm_source=newsletter').internal).toBe(false);
    expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
    expect(browser.cookieJar.writes).toEqual([]);
  });

  it('marks the browser on direct entry with ?analytics_internal=1', () => {
    const browser = createBrowser();

    expect(load(browser, '/signin?analytics_internal=1').internal).toBe(true);
    expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBe('true');
    expect(browser.cookieJar.cookie).toContain(`${COOKIE}=true`);
  });

  it('only accepts the exact values 1 and 0', () => {
    expect(load(createBrowser(), '/?analytics_internal=true').internal).toBe(false);
    expect(load(createBrowser(), '/?analytics_internal=yes').internal).toBe(false);
  });

  describe('consuming the URL parameter', () => {
    it('removes the marker from the address bar and keeps path, other params and hash', () => {
      const { internal, finalUrl } = load(
        createBrowser(),
        '/titles/the-butterfly-girl?utm_source=internal_qa&analytics_internal=1&utm_medium=test#comps'
      );

      expect(internal).toBe(true);
      expect(finalUrl).toBe('/titles/the-butterfly-girl?utm_source=internal_qa&utm_medium=test#comps');
    });

    it('leaves a clean URL when the marker was the only parameter', () => {
      expect(load(createBrowser(), '/titles/evergreen?analytics_internal=1').finalUrl).toBe(
        '/titles/evergreen'
      );
    });

    it('also removes unrecognised values so they cannot linger in a shared link', () => {
      const { internal, finalUrl } = load(createBrowser(), '/trial?analytics_internal=true&a=1');

      expect(internal).toBe(false);
      expect(finalUrl).toBe('/trial?a=1');
    });

    it('does not rewrite a URL that has no marker', () => {
      const addressBar = createAddressBar('/trial?utm_source=x#top');
      let replaced = false;
      addressBar.replace = () => {
        replaced = true;
      };

      resolveBrowserInternalTraffic({ ...createBrowser(), addressBar, hostname: 'localhost' });

      expect(replaced).toBe(false);
    });

    it('stays internal for later calls in the same page load after the URL is cleaned', () => {
      const browser = { storage: throwingStorage, cookieJar: throwingCookieJar };
      const addressBar = createAddressBar('/signin?analytics_internal=1');

      expect(resolveBrowserInternalTraffic({ ...browser, addressBar, hostname: 'localhost' })).toBe(true);
      expect(addressBar.href).toBe(`${ORIGIN}/signin`);
      // Router startup and later auth changes re-resolve against the cleaned URL.
      expect(resolveBrowserInternalTraffic({ ...browser, addressBar, hostname: 'localhost' })).toBe(true);
    });

    it('a copied, cleaned title URL does not mark a fresh browser', () => {
      const tester = createBrowser();
      const { finalUrl } = load(tester, '/titles/evergreen?analytics_internal=1&utm_source=qa');

      const recipient = createBrowser();
      const opened = load(recipient, finalUrl);

      expect(finalUrl).not.toContain('analytics_internal');
      expect(opened.internal).toBe(false);
      expect(recipient.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
      expect(recipient.cookieJar.writes).toEqual([]);
    });
  });

  describe('persistence', () => {
    it('stays internal on later page loads without the parameter (signup, OAuth return)', () => {
      const browser = createBrowser();
      load(browser, '/signin?analytics_internal=1');

      expect(load(browser, '/signup').internal).toBe(true);
      expect(load(browser, '/auth/callback?code=oauth-code').internal).toBe(true);
    });

    it('picks up a marker set on the website through the shared cookie, with no URL parameter', () => {
      const browser = { storage: createStorage(), cookieJar: createCookieJar({ [COOKIE]: 'true' }) };

      // Ordinary trial / signup / sign-in link: destination, query and hash untouched.
      const { internal, finalUrl } = load(browser, '/signup?title_redirect=abc#plans');

      expect(internal).toBe(true);
      expect(finalUrl).toBe('/signup?title_redirect=abc#plans');
      expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBe('true');
    });

    it('publishes a pre-existing localStorage marker to the shared cookie', () => {
      const browser = {
        storage: createStorage({ [INTERNAL_TRAFFIC_STORAGE_KEY]: 'true' }),
        cookieJar: createCookieJar(),
      };

      expect(load(browser, '/').internal).toBe(true);
      expect(browser.cookieJar.cookie).toContain(`${COOKIE}=true`);
    });

    it('survives the OAuth round trip through the cookie when localStorage is blocked', () => {
      const browser = { storage: throwingStorage, cookieJar: createCookieJar() };
      load(browser, '/signin?analytics_internal=1');

      expect(load(browser, '/auth/callback?code=oauth-code').internal).toBe(true);
    });

    it('ignores unrelated cookies and look-alike cookie names', () => {
      expect(load({ storage: createStorage(), cookieJar: createCookieJar({ other: 'true' }) }).internal).toBe(false);
      expect(
        load({ storage: createStorage(), cookieJar: createCookieJar({ [`x${COOKIE}`]: 'true' }) }).internal
      ).toBe(false);
    });
  });

  describe('explicit reset with ?analytics_internal=0', () => {
    it('clears the marker, removes the parameter, and stays cleared on later loads', () => {
      const browser = createBrowser();
      load(browser, '/?analytics_internal=1');

      const reset = load(browser, '/trial?analytics_internal=0&utm_source=x');

      expect(reset.internal).toBe(false);
      expect(reset.finalUrl).toBe('/trial?utm_source=x');
      expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
      expect(browser.cookieJar.cookie).toContain(`${COOKIE}=false`);
      expect(load(browser, '/').internal).toBe(false);
    });

    it('a reset on another host clears this origin too, through the shared cookie', () => {
      const browser = {
        // This origin still holds its own copy from an earlier marked visit...
        storage: createStorage({ [INTERNAL_TRAFFIC_STORAGE_KEY]: 'true' }),
        // ...but the website has since been opened with ?analytics_internal=0.
        cookieJar: createCookieJar({ [COOKIE]: 'false' }),
      };

      expect(load(browser, '/').internal).toBe(false);
      expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
    });

    it('can be marked again after a reset', () => {
      const browser = createBrowser();
      load(browser, '/?analytics_internal=1');
      load(browser, '/?analytics_internal=0');

      expect(load(browser, '/?analytics_internal=1').internal).toBe(true);
      expect(load(browser, '/').internal).toBe(true);
    });

    it('uses the last value when the parameter is repeated', () => {
      expect(load(createBrowser(), '/?analytics_internal=1&analytics_internal=0').internal).toBe(false);
      expect(load(createBrowser(), '/?analytics_internal=0&analytics_internal=1').internal).toBe(true);
    });

    it('does not override internal-host or trusted account-metadata classification', () => {
      const browser = createBrowser();
      const internalBrowser = load(browser, '/?analytics_internal=0').internal;

      expect(internalBrowser).toBe(false);
      expect(
        resolveAnalyticsTrafficType({ internalHost: false, internalBrowser, internalUser: true })
      ).toBe('internal');
      expect(resolveAnalyticsTrafficType({ internalHost: true, internalBrowser })).toBe('internal');
    });
  });

  describe('blocked storage and cookies', () => {
    const blocked = { storage: throwingStorage, cookieJar: throwingCookieJar };

    it('marks for the current page load only; the marker is lost on the next load', () => {
      expect(load(blocked, '/signin?analytics_internal=1').internal).toBe(true);
      // Nothing could be persisted, so a reload or the OAuth round trip starts unmarked.
      expect(load(blocked, '/auth/callback?code=oauth-code').internal).toBe(false);
    });

    it('a reset holds for the current page load but is not durable', () => {
      // The marker is readable, but neither store accepts the removal.
      const sticky = {
        storage: { ...throwingStorage, getItem: () => 'true' },
        cookieJar: throwingCookieJar,
      };

      expect(load(sticky, '/?analytics_internal=0').internal).toBe(false);
      // Documented limit: on the next load the unremovable marker is read again.
      expect(load(sticky, '/').internal).toBe(true);
    });

    it('does not throw when nothing is available', () => {
      expect(load(blocked, '/').internal).toBe(false);
      expect(load({ storage: null, cookieJar: null }, '/').internal).toBe(false);
      resetBrowserInternalTrafficForTests();
      expect(
        resolveBrowserInternalTraffic({ storage: null, cookieJar: null, addressBar: null, hostname: '' })
      ).toBe(false);
    });
  });

  it('does not treat the analytics_debug collection override as an internal marker', () => {
    const browser = createBrowser();
    const { internal, finalUrl } = load(browser, '/?analytics_debug=1');

    expect(internal).toBe(false);
    expect(finalUrl).toBe('/?analytics_debug=1');
    expect(browser.storage.getItem(INTERNAL_TRAFFIC_STORAGE_KEY)).toBeNull();
    expect(browser.cookieJar.writes).toEqual([]);
  });
});

describe('stripInternalTrafficParam', () => {
  it.each([
    ['https://a.test/p?analytics_internal=1', 'https://a.test/p'],
    ['https://a.test/p?analytics_internal=1#h', 'https://a.test/p#h'],
    ['https://a.test/p?a=1&analytics_internal=0&b=2', 'https://a.test/p?a=1&b=2'],
    ['https://a.test/p?a=%20x+y&analytics_internal=1', 'https://a.test/p?a=%20x+y'],
    ['https://a.test/p?analytics_internal=1&analytics_internal=0', 'https://a.test/p'],
    ['https://a.test/p?redirect=%2Fx%3Fanalytics_internal%3D1&analytics_internal=1', 'https://a.test/p?redirect=%2Fx%3Fanalytics_internal%3D1'],
  ])('%s -> %s', (input, expected) => {
    expect(stripInternalTrafficParam(input)).toBe(expected);
  });

  it.each([
    'https://a.test/p',
    'https://a.test/p?a=1#analytics_internal=1',
    'https://a.test/p?xanalytics_internal=1',
    'https://a.test/p?redirect=%2Fx%3Fanalytics_internal%3D1',
  ])('returns null when there is nothing to remove: %s', input => {
    expect(stripInternalTrafficParam(input)).toBeNull();
  });
});

describe('marker cookie', () => {
  it.each(['dashboard.kstorybridge.com', 'kstorybridge.com', 'www.kstorybridge.com', 'creator.kstorybridge.com'])(
    'is shared across KStoryBridge hosts from %s',
    hostname => {
      const cookie = buildInternalTrafficCookie(hostname, true);

      expect(isSharedMarkerHost(hostname)).toBe(true);
      expect(cookie).toContain(`${COOKIE}=true`);
      expect(cookie).toContain('Domain=.kstorybridge.com');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Lax');
      expect(cookie).toContain('Path=/');
    }
  );

  it.each(['localhost', 'kstorybridge-dashboard.vercel.app', 'notkstorybridge.com', 'kstorybridge.com.evil.example'])(
    'stays host-only on %s',
    hostname => {
      const cookie = buildInternalTrafficCookie(hostname, true);

      expect(isSharedMarkerHost(hostname)).toBe(false);
      expect(cookie).not.toContain('Domain=');
      expect(cookie).not.toContain('Secure');
    }
  );

  it('records an explicit reset as a false value rather than deleting the cookie', () => {
    expect(buildInternalTrafficCookie('dashboard.kstorybridge.com', false)).toContain(`${COOKIE}=false`);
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
