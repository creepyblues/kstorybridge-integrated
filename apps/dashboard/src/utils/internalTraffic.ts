/**
 * Browser-level internal-traffic marker for analytics.
 *
 * Staff, QA and agents open any KStoryBridge page with `?analytics_internal=1`
 * once. The browser is then remembered as internal:
 *   - in a cookie shared across `*.kstorybridge.com`, so the marker follows every
 *     ordinary website <-> dashboard link without any link carrying a parameter;
 *   - in localStorage on this origin (same key the marketing site already uses).
 *
 * `?analytics_internal=0` clears it. The shared cookie is then set to `false`,
 * which also clears the localStorage copy on the other hosts on their next load.
 *
 * The parameter is consumed: it is removed from the address bar as soon as it
 * is read, so a copied or shared URL never marks someone else's browser.
 *
 * This only ever labels traffic. It never enables analytics collection (that is
 * the separate `analytics_debug` override), and clearing it never overrides the
 * internal-host or trusted account-metadata signals.
 *
 * Mirrored by the inline script in apps/website/index.html — keep them in step.
 */

export const INTERNAL_TRAFFIC_PARAM = 'analytics_internal';
export const INTERNAL_TRAFFIC_STORAGE_KEY = 'ksb_internal_analytics_traffic';
export const INTERNAL_TRAFFIC_COOKIE = 'ksb_internal_analytics_traffic';

const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const SHARED_COOKIE_DOMAIN = 'kstorybridge.com';

type MarkerStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Minimal `document`-like surface so cookie access can be faked in tests. */
export interface MarkerCookieJar {
  cookie: string;
}

/** Minimal `history`/`location` surface used to consume the URL parameter. */
export interface MarkerAddressBar {
  href: string;
  replace: (url: string) => void;
}

export interface InternalTrafficEnvironment {
  storage?: MarkerStorage | null;
  cookieJar?: MarkerCookieJar | null;
  addressBar?: MarkerAddressBar | null;
  hostname?: string;
}

type MarkerRequest = 'set' | 'clear' | null;

// State for the current page load. `null` means "no explicit request yet".
// It is the fallback when storage and cookies are blocked or throw.
let requestedThisLoad: MarkerRequest = null;

/**
 * True when the marker cookie can be shared with the other KStoryBridge hosts.
 * Elsewhere (localhost, preview hosts) the cookie is host-only and a
 * cross-host hop has to carry the marker in the URL instead.
 */
export const isSharedMarkerHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase();
  return host === SHARED_COOKIE_DOMAIN || host.endsWith(`.${SHARED_COOKIE_DOMAIN}`);
};

export const buildInternalTrafficCookie = (hostname: string, internal: boolean): string =>
  [
    `${INTERNAL_TRAFFIC_COOKIE}=${internal ? 'true' : 'false'}`,
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
    'SameSite=Lax',
    ...(isSharedMarkerHost(hostname) ? [`Domain=.${SHARED_COOKIE_DOMAIN}`, 'Secure'] : []),
  ].join('; ');

/**
 * Removes the marker parameter from a URL, leaving the path, every other query
 * parameter (order and encoding untouched) and the hash exactly as they were.
 * Returns null when the URL does not contain the parameter.
 */
export const stripInternalTrafficParam = (href: string): string | null => {
  const hashIndex = href.indexOf('#');
  const hash = hashIndex === -1 ? '' : href.slice(hashIndex);
  const beforeHash = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const queryIndex = beforeHash.indexOf('?');
  if (queryIndex === -1) return null;

  const base = beforeHash.slice(0, queryIndex);
  const pairs = beforeHash.slice(queryIndex + 1).split('&');
  const isMarker = (pair: string): boolean => {
    const rawName = pair.split('=')[0];
    try {
      return decodeURIComponent(rawName.replace(/\+/g, ' ')) === INTERNAL_TRAFFIC_PARAM;
    } catch {
      return false;
    }
  };

  const kept = pairs.filter(pair => !isMarker(pair));
  if (kept.length === pairs.length) return null;

  const query = kept.filter(pair => pair !== '').join('&');
  return `${base}${query ? `?${query}` : ''}${hash}`;
};

const readRequest = (href: string): MarkerRequest => {
  const queryIndex = href.indexOf('?');
  if (queryIndex === -1) return null;
  const hashIndex = href.indexOf('#');
  const query = href.slice(queryIndex + 1, hashIndex === -1 ? undefined : hashIndex);
  // The last occurrence wins, matching how a hand-edited URL is usually read.
  const values = new URLSearchParams(query).getAll(INTERNAL_TRAFFIC_PARAM);
  const value = values[values.length - 1];
  if (value === '1') return 'set';
  if (value === '0') return 'clear';
  return null;
};

const readStoredMarker = (storage: MarkerStorage | null): boolean => {
  try {
    return storage?.getItem(INTERNAL_TRAFFIC_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
};

const writeStoredMarker = (storage: MarkerStorage | null, internal: boolean): void => {
  try {
    if (internal) storage?.setItem(INTERNAL_TRAFFIC_STORAGE_KEY, 'true');
    else storage?.removeItem(INTERNAL_TRAFFIC_STORAGE_KEY);
  } catch {
    // Storage unavailable: the in-memory state still covers this page load.
  }
};

/** 'true' | 'false' when the marker cookie is present with that value, else null. */
const readCookieMarker = (cookieJar: MarkerCookieJar | null): boolean | null => {
  try {
    const entries = (cookieJar?.cookie ?? '').split(';').map(entry => entry.trim());
    if (entries.includes(`${INTERNAL_TRAFFIC_COOKIE}=true`)) return true;
    if (entries.includes(`${INTERNAL_TRAFFIC_COOKIE}=false`)) return false;
    return null;
  } catch {
    return null;
  }
};

const writeCookieMarker = (
  cookieJar: MarkerCookieJar | null,
  hostname: string,
  internal: boolean
): void => {
  try {
    if (cookieJar) cookieJar.cookie = buildInternalTrafficCookie(hostname, internal);
  } catch {
    // Cookies unavailable: localStorage or the in-memory state still apply.
  }
};

const getLocalStorage = (): MarkerStorage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

const getCookieJar = (): MarkerCookieJar | null =>
  typeof document === 'undefined' ? null : document;

const getAddressBar = (): MarkerAddressBar | null => {
  if (typeof window === 'undefined') return null;
  return {
    get href() {
      return window.location.href;
    },
    replace: (url: string) => {
      window.history.replaceState(window.history.state, '', url);
    },
  };
};

/**
 * Returns true when this browser is marked internal.
 *
 * If the current URL carries `analytics_internal=1|0` the request is applied
 * and the parameter is removed from the address bar. Safe to call repeatedly.
 */
export const resolveBrowserInternalTraffic = ({
  storage = getLocalStorage(),
  cookieJar = getCookieJar(),
  addressBar = getAddressBar(),
  hostname = typeof window === 'undefined' ? '' : window.location.hostname,
}: InternalTrafficEnvironment = {}): boolean => {
  let href = '';
  try {
    href = addressBar?.href ?? '';
  } catch {
    href = '';
  }

  const request = readRequest(href);
  if (request) {
    requestedThisLoad = request;
    const internal = request === 'set';
    writeStoredMarker(storage, internal);
    writeCookieMarker(cookieJar, hostname, internal);
  }

  // Consume the parameter (any value) so it cannot be copied, shared, or
  // re-read by the router after startup.
  const cleaned = stripInternalTrafficParam(href);
  if (cleaned !== null) {
    try {
      addressBar?.replace(cleaned);
    } catch {
      // Could not rewrite the URL; classification above still applies.
    }
  }

  if (requestedThisLoad) return requestedThisLoad === 'set';

  const cookieMarker = readCookieMarker(cookieJar);
  if (cookieMarker === false) {
    // Cleared on another KStoryBridge host: drop this origin's copy as well.
    if (readStoredMarker(storage)) writeStoredMarker(storage, false);
    return false;
  }

  const storedLocally = readStoredMarker(storage);
  if (cookieMarker === true) {
    if (!storedLocally) writeStoredMarker(storage, true);
    return true;
  }

  if (storedLocally) {
    // Marked before the shared cookie existed: publish it to the other hosts.
    writeCookieMarker(cookieJar, hostname, true);
    return true;
  }

  return false;
};

/** Test-only: forget this page load's explicit request. */
export const resetBrowserInternalTrafficForTests = (): void => {
  requestedThisLoad = null;
};
