'use client';

import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { fullHistoryCopy } from '@/lib/full-history/full-history-copy';
import type { HistoryAccess } from '@/lib/full-history/history-access-contract';
import { FullHistoryLine, LoadHistoryButton } from './FullHistoryNote';

export function offerDismissedKey(siteId: string): string {
  return `pwusage:full-history-offer-dismissed:${siteId}`;
}

/** Storage can be unavailable (private browsing, blocked cookies); then the offer is simply not dismissed. */
export function isOfferDismissed(storage: Storage, siteId: string): boolean {
  try {
    return storage.getItem(offerDismissedKey(siteId)) === '1';
  } catch {
    return false;
  }
}

export function dismissOffer(storage: Storage, siteId: string): void {
  try {
    storage.setItem(offerDismissedKey(siteId), '1');
  } catch {
    // Not persisted: the offer returns on the next visit.
  }
}

/** Storage has no change feed here: a dismissal in this tab is tracked by state. */
const noSubscribe = () => () => undefined;

/**
 * The dashboard's full-history card, below the solar setup banner. Available shows the offer (dismissible
 * on this device); loading shows one quiet status line; locked and covered show nothing.
 */
export function FullHistoryCard({ siteId, access, installed }: {
  siteId: string;
  access: HistoryAccess | null;
  /** The site's install day, site-local YYYY-MM-DD. */
  installed: string;
}) {
  // Read from storage without a state effect: the server renders the offer, and a dismissed site
  // hydrates to the same markup before the client reads its stored choice.
  const storedDismissal = useSyncExternalStore(
    noSubscribe,
    () => isOfferDismissed(window.localStorage, siteId),
    () => false,
  );
  const [dismissedHere, setDismissedHere] = useState(false);
  const dismissed = storedDismissal || dismissedHere;

  if (!access || access.state === 'locked' || access.state === 'covered') return null;
  const copy = fullHistoryCopy(access, installed);

  if (access.state === 'loading') {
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
    dismissOffer(window.localStorage, siteId);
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
