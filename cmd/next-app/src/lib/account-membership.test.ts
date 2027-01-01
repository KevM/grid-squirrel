import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/oauth/grants/route';
import { DELETE } from '@/app/api/oauth/grants/[id]/route';
import { GET as historyAccess } from '@/app/api/site/[id]/history/access/route';
import { POST as changeControl } from '@/app/api/admin/emergency-controls/route';
import { withRequestContext } from './request-context';

const fixture = vi.hoisted(() => ({
    actor: 'owner',
    members: new Set<string>(),
    grants: new Map<string, string>(),
    revoked: false,
    list: vi.fn(),
    shared: vi.fn(),
    history: vi.fn(),
    change: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: () => ({ get: () => ({ value: true }) }) }));
vi.mock('./auth-jwt', () => ({
    verifySiteToken: () => ({ sub: fixture.actor, sid: fixture.actor }),
    validateSessionAgainstAuthState: () => null,
}));
vi.mock('./session-revocation-repo', () => ({ isSessionRevoked: () => fixture.revoked }));
vi.mock('./user-repo', () => ({ UserRepo: class {
    getAuthState() { return { roles: ['user'], sessionVersion: 0, isActive: true }; }
} }));
vi.mock('./site-repo', () => ({ SiteRepo: class {
    getSite() { return { id: 'home' }; }
    getSiteSummariesForUser(id: string) {
        return fixture.members.has(id) ? [{ id: 'home', name: 'Home' }] : [];
    }
} }));
vi.mock('./observability', () => ({
    observeRoute: (_path: string, handler: unknown) => handler,
    setLogContext: vi.fn(),
    logSessionRejection: vi.fn(),
    logEvent: vi.fn(),
}));
vi.mock('./shared-home', () => ({ sharedIntegrations: fixture.shared }));
vi.mock('./db', () => ({ pool: {} }));
vi.mock('@/features/full-history/server/history-access', () => ({ readHistoryAccess: fixture.history }));
vi.mock('./emergency-controls', () => ({ changeControl: fixture.change }));
vi.mock('./oauth/oauth-repo', () => ({
    listUserOAuthGrantsForSite: fixture.list,
    revokeUserOAuthGrant: (user: string, id: string) =>
        fixture.grants.get(user) === id && fixture.grants.delete(user),
}));

const memberGrant = '00000000-0000-4000-8000-000000000001';
const url = 'https://example.test/api/oauth/grants';

describe.each([true, false])('connected apps with browser origin %s', browser => {
    const headers = browser ? { origin: new URL(url).origin } : undefined;

    beforeEach(() => {
        fixture.members = new Set(['owner', 'member']);
        fixture.grants = new Map([['owner', 'other'], ['member', memberGrant]]);
        fixture.revoked = false;
        fixture.history.mockReset().mockResolvedValue({});
        fixture.change.mockReset();
        fixture.shared.mockReset().mockResolvedValue([]);
        fixture.list.mockReset().mockImplementation((user: string, site: string) =>
            site === 'home' && fixture.grants.has(user) ? [{ id: fixture.grants.get(user) }] : []);
    });

    function read(actor: string) {
        fixture.actor = actor;
        return withRequestContext(async () => {
            const response = await GET(new NextRequest(url + '?siteId=home', { headers }));
            const { grants } = await response.json();
            return {
                status: response.status,
                count: grants?.length,
                memberGrant: grants?.[0]?.id === memberGrant,
            };
        });
    }

    function history(actor: string) {
        fixture.actor = actor;
        return withRequestContext(async () => (await historyAccess(
            new NextRequest('https://example.test/api/site/home/history/access', { headers }),
            { params: Promise.resolve({ id: 'home' }) },
        )).status);
    }

    function revoke(actor: string) {
        fixture.actor = actor;
        return withRequestContext(async () => (await DELETE(
            new NextRequest(url + '/' + memberGrant, { method: 'DELETE', headers }),
            { params: Promise.resolve({ id: memberGrant }) },
        )).status);
    }

    it('rechecks membership on each request before listing any grants', async () => {
        const allowed = { status: 200, count: 1, memberGrant: true };
        const denied = { status: 403, count: undefined, memberGrant: false };
        expect(await history('member')).toBe(200);
        expect(await history('unrelated')).toBe(401);
        expect(await read('member')).toEqual(allowed);
        expect(await read('unrelated')).toEqual(denied);
        fixture.members.delete('member');
        expect(await read('member')).toEqual(denied);
        expect(fixture.list.mock.calls.length).toBe(1);
        expect(fixture.shared.mock.calls.length).toBe(1);
        expect(await history('member')).toBe(401);
        expect(fixture.history.mock.calls.length).toBe(1);
        expect(await history('owner')).toBe(200);
        expect(await read('owner')).toEqual({ ...allowed, memberGrant: false });
    });

    it('denies control changes even for signed-in home members', async () => {
        for (const actor of ['owner', 'member', 'unrelated']) {
            fixture.actor = actor;
            const response = await withRequestContext(() => changeControl(new NextRequest(
                'https://example.test/api/admin/emergency-controls', {
                    method: 'POST',
                    headers: { ...headers, 'content-type': 'application/json' },
                    body: JSON.stringify({ control: 'billing_paused', paused: true, revision: 0 }),
                },
            )));
            expect(response.status).toBe(403);
        }
        expect(fixture.change.mock.calls.length).toBe(0);
    });

    it('limits revocation to the granting account and rejects a revoked session', async () => {
        expect(await revoke('owner')).toBe(404);
        expect(await revoke('unrelated')).toBe(404);
        fixture.revoked = true;
        expect(await revoke('member')).toBe(401);
        expect((await read('member')).status).toBe(401);
        fixture.revoked = false;
        expect(await revoke('member')).toBe(200);
        expect((await read('member')).count).toBe(0);
        expect((await read('owner')).count).toBe(1);
    });
});
