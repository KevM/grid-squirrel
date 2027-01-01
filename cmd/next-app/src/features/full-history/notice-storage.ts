/** A finished walk is announced only this long after it finished. */
const DONE_NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function offerDismissedKey(siteId: string): string {
  return `pwusage:full-history-offer-dismissed:${siteId}`;
}

/** Holds the completedAt of the finish notice last shown on this device for the site. */
export function doneNoticeKey(siteId: string): string {
  return `pwusage:full-history-done-seen:${siteId}`;
}

/**
 * The browser's localStorage, or null when it is unavailable. Reading the property itself throws when
 * storage is blocked, so the access is guarded too.
 */
export function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Null storage (blocked, or no window on the server) means the offer is not dismissed. */
export function isOfferDismissed(storage: Storage | null, siteId: string): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(offerDismissedKey(siteId)) === '1';
  } catch {
    return false;
  }
}

export function dismissOffer(storage: Storage | null, siteId: string): void {
  if (!storage) return;
  try {
    storage.setItem(offerDismissedKey(siteId), '1');
  } catch {
    // Not persisted: the offer returns on the next visit.
  }
}

/** The finish notice is due once per completion: it is new, recent, and not yet shown on this device. */
export function isDoneNoticeDue(storage: Storage, siteId: string, completedAt: string): boolean {
  try {
    if (storage.getItem(doneNoticeKey(siteId)) === completedAt) return false;
  } catch {
    return false;
  }
  return Date.now() - Date.parse(completedAt) <= DONE_NOTICE_WINDOW_MS;
}
