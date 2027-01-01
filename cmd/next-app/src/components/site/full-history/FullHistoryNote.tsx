'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { fullHistoryCopy, type FullHistoryAction } from '@/features/full-history/presentation/full-history-copy';
import type { HistoryAccess, HistoryAccessBody } from '@/features/full-history/contracts/history-access-contract';
import { siteSettingsHref } from '@/lib/site-settings';

/** POSTs the opt-in for a site. True when the server accepted it. */
export async function requestFullHistoryOptIn(
  siteId: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<boolean> {
  const res = await send(`/api/site/${encodeURIComponent(siteId)}/history/opt-in`, { method: 'POST', credentials: 'include' });
  return res.ok;
}

/** Reads the site's access state. Null when the server refuses or the body has no access state. */
export async function fetchFullHistoryAccess(
  siteId: string,
  send: (url: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<HistoryAccess | null> {
  const res = await send(`/api/site/${encodeURIComponent(siteId)}/history/access`, { credentials: 'include' });
  if (!res.ok) return null;
  const body = (await res.json()) as HistoryAccessBody;
  return body.access;
}

/** The "Load history" action: opts in, then refreshes the server-rendered page. */
export function LoadHistoryButton({ siteId }: { siteId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    setPending(true);
    setFailed(false);
    try {
      if (await requestFullHistoryOptIn(siteId)) router.refresh();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={load}>Load history</Button>
      {failed && <span role="alert" className="text-xs text-muted-foreground">Loading didn’t start. Try again.</span>}
    </span>
  );
}

/** The state's line. The rate plan and reconnect fixes are the line's link. */
export function FullHistoryLine({ siteId, line, action }: { siteId: string; line: string; action: FullHistoryAction | null }) {
  if (action === 'rate_plan') {
    return <Link tabIndex={0} href={siteSettingsHref(siteId, 'billing')} prefetch={false} className="underline underline-offset-4">{line}</Link>;
  }
  if (action === 'reconnect') {
    return <Link tabIndex={0} href={`/login?callback=${encodeURIComponent(`/site/${siteId}`)}`} prefetch={false} className="underline underline-offset-4">{line}</Link>;
  }
  return <>{line}</>;
}

/**
 * The quiet gate line where a site's history runs out (history view, Savings, Payback). It becomes the
 * Load action once the state is available. `withReason` adds the one-sentence reason (settings entry).
 * Dismissing the dashboard offer never hides it.
 */
export function FullHistoryNote({ siteId, access, installed, withReason = false }: {
  siteId: string;
  access: HistoryAccess | null;
  /** The site's install day, site-local YYYY-MM-DD. */
  installed: string;
  withReason?: boolean;
}) {
  if (!access) return null;
  const copy = fullHistoryCopy(access, installed);
  if (access.state === 'available') {
    return (
      <div className="space-y-2 text-sm">
        <LoadHistoryButton siteId={siteId} />
        {withReason && <p className="text-muted-foreground">{copy.reason}</p>}
      </div>
    );
  }
  // The reason only accompanies a line or the Load action; with neither there is nothing to explain.
  if (copy.line === null) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-foreground"><FullHistoryLine siteId={siteId} line={copy.line} action={copy.action} /></p>
      {withReason && <p className="text-muted-foreground">{copy.reason}</p>}
    </div>
  );
}
