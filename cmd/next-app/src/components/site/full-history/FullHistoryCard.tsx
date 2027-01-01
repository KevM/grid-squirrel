'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { fullHistoryCopy, fullHistoryDoneText } from '@/features/full-history/presentation/full-history-copy';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryLine, LoadHistoryButton, fetchFullHistoryAccess } from './FullHistoryNote';

/** How often a visible loading card re-reads the access state. */
export const HISTORY_POLL_MS = 90_000;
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

/** Storage has no change feed here: a dismissal in this tab is tracked by state. */
const noSubscribe = () => () => undefined;

/** The finish notice is due once per completion: it is new, recent, and not yet shown on this device. */
function isDoneNoticeDue(storage: Storage, siteId: string, completedAt: string): boolean {
  try {
    if (storage.getItem(doneNoticeKey(siteId)) === completedAt) return false;
  } catch {
    return false;
  }
  return Date.now() - Date.parse(completedAt) <= DONE_NOTICE_WINDOW_MS;
}

/**
 * The one-time finish notice. Due once per completion (keyed by completedAt): its decision is taken on
 * mount and held, so the notice stays up for the visit and is marked seen as soon as it shows.
 */
function FullHistoryDoneNotice({ siteId, completedAt, text }: { siteId: string; completedAt: string; text: string }) {
  const [due] = useState(() => {
    const storage = safeStorage();
    return storage !== null && isDoneNoticeDue(storage, siteId, completedAt);
  });
  useEffect(() => {
    if (!due) return;
    try {
      safeStorage()?.setItem(doneNoticeKey(siteId), completedAt);
    } catch {
      // Not persisted: the notice may show again on the next visit.
    }
  }, [due, siteId, completedAt]);
  if (!due) return null;
  return (
    <section role="status" className="mb-4 rounded-lg border border-border bg-bg-base px-4 py-3">
      <p className="text-sm text-foreground">{text}</p>
    </section>
  );
}

/**
 * The dashboard's full-history card, below the solar setup banner. Available shows the offer (dismissible
 * on this device); loading shows one quiet status line and re-reads the state while the tab is visible;
 * covered shows the finish notice once per completion, else nothing; locked shows nothing.
 */
export function FullHistoryCard({ siteId, access, installed }: {
  siteId: string;
  access: HistoryAccess | null;
  /** The site's install day, site-local YYYY-MM-DD. */
  installed: string;
}) {
  const router = useRouter();
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  // Read from storage without a state effect: the server renders the offer, and a dismissed site
  // hydrates to the same markup before the client reads its stored choice.
  const storedDismissal = useSyncExternalStore(
    noSubscribe,
    () => isOfferDismissed(safeStorage(), siteId),
    () => false,
  );
  const [dismissedHere, setDismissedHere] = useState(false);
  const dismissed = storedDismissal || dismissedHere;

  // A polled state applies only to the access prop it was polled from; a new prop (after a refresh) wins.
  const [polled, setPolled] = useState<{ from: HistoryAccess | null; access: HistoryAccess } | null>(null);
  const current = polled && polled.from === access ? polled.access : access;
  const loading = current?.state === 'loading';

  useEffect(() => {
    if (!loading) return undefined;
    let active = true;
    const poll = async () => {
      if (document.visibilityState !== 'visible') return;
      const next = await fetchFullHistoryAccess(siteId).catch(() => null);
      if (!active || next === null) return;
      setPolled({ from: access, access: next });
      if (next.state === 'covered') router.refresh();
    };
    const timer = setInterval(poll, HISTORY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loading, siteId, access, router]);

  if (current?.state === 'covered') {
    // Client only: the notice reads storage, so the server and the first client render both show nothing.
    const text = fullHistoryDoneText(current);
    if (!mounted || text === null || current.completedAt === null) return null;
    return <FullHistoryDoneNotice key={current.completedAt} siteId={siteId} completedAt={current.completedAt} text={text} />;
  }
  if (!current || current.state === 'locked') return null;
  const copy = fullHistoryCopy(current, installed);

  if (current.state === 'loading') {
    return (
      <div className="mb-4 rounded-lg border border-border bg-bg-base px-4 py-3">
        <p className="text-sm text-foreground">
          {copy.line !== null && <FullHistoryLine siteId={siteId} line={copy.line} action={copy.action} />}
        </p>
      </div>
    );
  }

  if (dismissed) return null;

  const dismiss = () => {
    dismissOffer(safeStorage(), siteId);
    setDismissedHere(true);
  };

  return (
    <section className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-bg-base px-4 py-3">
      <div>
        <p className="text-sm font-medium text-foreground">{copy.title}</p>
        <p className="text-xs text-muted-foreground">{copy.body}</p>
      </div>
      <div className="flex items-center gap-2">
        <LoadHistoryButton siteId={siteId} />
        <Button type="button" variant="outline" size="sm" onClick={dismiss}>Dismiss</Button>
      </div>
    </section>
  );
}
