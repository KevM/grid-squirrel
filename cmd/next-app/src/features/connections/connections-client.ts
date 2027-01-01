import type { UserOAuthGrantSummary } from '@/lib/oauth/types';

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function requestConnections(siteId: string, fetchFn: FetchFn = fetch, signal?: AbortSignal) {
    const res = await fetchFn(`/api/oauth/grants?siteId=${encodeURIComponent(siteId)}`, { signal });
    if (!res.ok) throw new Error(`Couldn’t load connections (${res.status})`);
    return (await res.json()) as { grants: UserOAuthGrantSummary[]; shared?: string[] };
}

/** Creates an integration token. The raw token is in this response only. */
export async function requestCreateToken(siteId: string, name: string, fetchFn: FetchFn = fetch) {
    const res = await fetchFn('/api/oauth/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId, name }),
    });
    if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        throw new Error(typeof body?.error === 'string' ? body.error : 'Couldn’t create the integration token.');
    }
    return (await res.json()) as { grant: UserOAuthGrantSummary; token: string };
}

/** Disconnects an app or revokes a token. A 404 means it is already gone. */
export async function requestRevoke(grantId: string, fetchFn: FetchFn = fetch): Promise<boolean> {
    try {
        const res = await fetchFn(`/api/oauth/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE' });
        return res.ok || res.status === 404;
    } catch {
        return false;
    }
}

export const withCreated = (grants: UserOAuthGrantSummary[], grant: UserOAuthGrantSummary) => [grant, ...grants];
export const withoutGrant = (grants: UserOAuthGrantSummary[], grantId: string) => grants.filter(g => g.id !== grantId);

/** Ends every session, disconnects every connected app and revokes every integration token. True when the server confirmed it. */
export async function requestSignOutEverywhere(fetchFn: FetchFn = fetch): Promise<boolean> {
    try {
        const res = await fetchFn('/api/auth/sign-out-everywhere', { method: 'POST' });
        return res.ok;
    } catch {
        return false;
    }
}
