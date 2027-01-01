'use client';

import { useHistoryAccess } from '../use-history-access';
import { dismissOffer, doneNoticeKey, isDoneNoticeDue, isOfferDismissed, safeStorage } from '../notice-storage';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/Button';
import { fullHistoryCopy, fullHistoryDoneText } from '@/features/full-history/presentation/full-history-copy';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';
import { FullHistoryLine, LoadHistoryButton } from './FullHistoryNote';

/** Storage has no change feed here: a dismissal in this tab is tracked by state. */
const noSubscribe = () => () => undefined;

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
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);
  // Read from storage without a state effect: the server renders the offer, and a dismissed site
  // hydrates to the same markup before the client reads its stored choice.
  const storedDismissal = useSyncExternalStore(
    noSubscribe,
    () => isOfferDismissed(safeStorage(), siteId),
    () => false,
  );
  const [dismissedSite, setDismissedSite] = useState<string | null>(null);
  const dismissed = storedDismissal || dismissedSite === siteId;

  const current = useHistoryAccess(siteId, access);

  if (current?.state === 'covered') {
    // Client only: the notice reads storage, so the server and the first client render both show nothing.
    const text = fullHistoryDoneText(current);
    if (!mounted || text === null || current.completedAt === null) return null;
    return <FullHistoryDoneNotice key={siteId + current.completedAt} siteId={siteId} completedAt={current.completedAt} text={text} />;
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
    setDismissedSite(siteId);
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
