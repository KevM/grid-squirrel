import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { HistoryAccess } from './contracts/history-access-contract';
import { fetchFullHistoryAccess } from './access-client';

/** How often a visible loading card re-reads the access state. */
export const HISTORY_POLL_MS = 90_000;

export function useHistoryAccess(siteId: string, access: HistoryAccess | null) {
  const router = useRouter();
  // A polled state applies only to the access prop it was polled from; a new prop (after a refresh) wins.
  const [polled, setPolled] = useState<{ siteId: string; from: HistoryAccess | null; access: HistoryAccess } | null>(null);
  const current = polled?.siteId === siteId && polled.from === access ? polled.access : access;
  const loading = current?.state === 'loading';

  useEffect(() => {
    if (!loading) return undefined;
    let active = true;
    let pending = false;
    const poll = async () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      const next = await fetchFullHistoryAccess(siteId).catch(() => null);
      pending = false;
      if (!active || next === null) return;
      setPolled({ siteId, from: access, access: next });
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

  return current;
}
