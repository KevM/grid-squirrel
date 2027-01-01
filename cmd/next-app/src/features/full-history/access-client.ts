import type { HistoryAccess, HistoryAccessBody } from './contracts/history-access-contract';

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
