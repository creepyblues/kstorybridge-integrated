/**
 * Browser-level internal-traffic marker for analytics.
 *
 * Staff, QA and agents visit `?analytics_internal=1` once; the browser is then
 * remembered as internal on this origin (same convention and storage key as the
 * marketing site). This only ever labels traffic as internal. It never enables
 * analytics collection — that is the separate `analytics_debug` override.
 *
 * The marker is deliberately one-way: nothing in the app clears it, so a later
 * auth state change cannot reclassify an internal session as external.
 */

export const INTERNAL_TRAFFIC_PARAM = 'analytics_internal';
export const INTERNAL_TRAFFIC_STORAGE_KEY = 'ksb_internal_analytics_traffic';

type MarkerStorage = Pick<Storage, 'getItem' | 'setItem'>;

// Fallback for browsers where storage is blocked or throws (private modes,
// strict cookie settings). It lasts for the current page load only.
let markedInMemory = false;

const readStoredMarker = (storage: MarkerStorage | null): boolean => {
  try {
    return storage?.getItem(INTERNAL_TRAFFIC_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
};

const persistMarker = (storage: MarkerStorage | null): void => {
  try {
    storage?.setItem(INTERNAL_TRAFFIC_STORAGE_KEY, 'true');
  } catch {
    // Storage unavailable: the in-memory marker still covers this page load.
  }
};

const getLocalStorage = (): MarkerStorage | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};

/**
 * Returns true when this browser is marked internal, recording the marker if
 * the current URL requests it.
 */
export const resolveBrowserInternalTraffic = (
  search: string = typeof window === 'undefined' ? '' : window.location.search,
  storage: MarkerStorage | null = getLocalStorage()
): boolean => {
  const requested = new URLSearchParams(search).get(INTERNAL_TRAFFIC_PARAM) === '1';
  if (requested) {
    markedInMemory = true;
    persistMarker(storage);
  }

  return markedInMemory || readStoredMarker(storage);
};

/** Test-only: reset the in-memory fallback between cases. */
export const resetBrowserInternalTrafficForTests = (): void => {
  markedInMemory = false;
};
