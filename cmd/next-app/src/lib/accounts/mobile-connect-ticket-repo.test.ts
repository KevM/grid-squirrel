import { describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query } }));
import { createMobileConnectTicket, peekMobileConnectTicket } from './mobile-connect-ticket-repo';
import { hashCarryoverSecret } from './session-carryover-repo';

const identity = { sessionId: 'test-session', originalIat: Math.floor(Date.now() / 1000) };

describe('createMobileConnectTicket', () => {
    it('stores only the hash: the raw ticket is returned and appears in no query', async () => {
        query.mockReset();
        query.mockResolvedValue({ rows: [] });

        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 2 });

        expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const insert = query.mock.calls.find(call => String(call[0]).includes('INSERT'));
        expect(insert?.[1]).toEqual([hashCarryoverSecret(ticket), 'u1', 2, identity.sessionId, identity.originalIat]);
        for (const call of query.mock.calls) {
            expect(JSON.stringify(call)).not.toContain(ticket);
        }
    });
});

describe('createMobileConnectTicket housekeeping', () => {
    it('bounds the expired-row cleanup and supersedes earlier unconsumed tickets of the account', async () => {
        query.mockReset();
        query.mockResolvedValue({ rows: [] });
        await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 2 });
        const cleanup = query.mock.calls.find(call => String(call[0]).includes('expires_at < now()'));
        expect(String(cleanup?.[0])).toMatch(/LIMIT/);
        const supersede = query.mock.calls.find(call => /DELETE[\s\S]*user_id = \$1[\s\S]*consumed_at IS NULL/.test(String(call[0])));
        expect(supersede?.[1]).toEqual(['u1']);
        const order = query.mock.calls.map(call => String(call[0]).trim().split(/\s/)[0]);
        expect(order.lastIndexOf('INSERT')).toBe(order.length - 1);
    });
});

describe('peekMobileConnectTicket', () => {
    it('only reads: no UPDATE, and the raw ticket is not in the query', async () => {
        query.mockReset();
        query.mockResolvedValue({ rows: [{ user_id: 'u1', session_version: 2, session_id: identity.sessionId, original_iat: String(identity.originalIat), consumed_at: null, expired: false }] });

        expect(await peekMobileConnectTicket('raw-ticket')).toEqual({ ok: true, ...identity, userId: 'u1', sessionVersion: 2 });
        expect(query).toHaveBeenCalledTimes(2);
        expect(String(query.mock.calls[0][0])).not.toMatch(/UPDATE|DELETE|INSERT/);
        expect(JSON.stringify(query.mock.calls)).not.toContain('raw-ticket');
    });
    it.each([
        [[], 'unknown'],
        [[{ user_id: 'u1', session_version: 2, consumed_at: new Date(), expired: false }], 'used'],
        [[{ user_id: 'u1', session_version: 2, consumed_at: null, expired: true }], 'expired'],
    ])('reports %j as %s', async (rows, reason) => {
        query.mockReset();
        query.mockResolvedValue({ rows });
        expect(await peekMobileConnectTicket('t')).toEqual({ ok: false, reason });
    });
});
