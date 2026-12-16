import { describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query } }));
import { createMobileConnectTicket } from './mobile-connect-ticket-repo';
import { hashCarryoverSecret } from './session-carryover-repo';

describe('createMobileConnectTicket', () => {
    it('stores only the hash: the raw ticket is returned and appears in no query', async () => {
        query.mockReset();
        query.mockResolvedValue({ rows: [] });

        const ticket = await createMobileConnectTicket({ userId: 'u1', sessionVersion: 2 });

        expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const insert = query.mock.calls.find(call => String(call[0]).includes('INSERT'));
        expect(insert?.[1]).toEqual([hashCarryoverSecret(ticket), 'u1', 2]);
        for (const call of query.mock.calls) {
            expect(JSON.stringify(call)).not.toContain(ticket);
        }
    });
});
