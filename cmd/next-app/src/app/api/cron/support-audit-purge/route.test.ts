import { readFile } from 'node:fs/promises';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({
    query: vi.fn(), log: vi.fn(), authorize: vi.fn(), dev: vi.fn(),
}));
vi.mock('@/lib/cron-auth', () => ({ authorizeCron: mocks.authorize }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ isDevDatabase: mocks.dev }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/observability', () => ({
    observeRoute: (_: string, handler: unknown) => handler, logEvent: mocks.log,
}));

const run = () => GET(new NextRequest('https://example.test/api/cron/support-audit-purge'));

describe('independent support audit purge', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.dev.mockResolvedValue(false);
    });

    it('schedules only the purge endpoint twelve hours after account verification', async () => {
        const morning = await readFile('db-migrations/20261212075316_cron_gate_backfill_and_check_users.sql', 'utf8');
        const evening = await readFile('db-migrations/20261221002732_support_audit_second_purge.sql', 'utf8');
        expect(/'check-users-trigger',\s*'21 8 \* \* \*'/.test(morning)).toBe(true);
        expect(/'support-audit-purge-trigger',\s*'21 20 \* \* \*'/.test(evening)).toBe(true);
        expect(evening.includes('/api/cron/support-audit-purge')).toBe(true);
        expect(evening.includes('/api/cron/check-users')).toBe(false);
    });

    it('rejects unauthorized calls before checking the database and skips Dev', async () => {
        mocks.authorize.mockReturnValueOnce(new Response(null, { status: 401 }));
        expect((await run()).status).toBe(401);
        expect(mocks.dev.mock.calls.length).toBe(0);
        mocks.dev.mockResolvedValue(true);
        expect((await run()).status).toBe(200);
        expect(mocks.query.mock.calls.length).toBe(0);
    });

    it('executes only the purge and reports overdue rows without identifiers', async () => {
        mocks.query.mockResolvedValue({ rows: [{ overdue: true, removed: '1' }] });
        expect((await run()).status).toBe(200);
        expect(mocks.query.mock.calls.length).toBe(1);
        expect(mocks.query.mock.calls[0][0].includes('public.purge_support_audits()')).toBe(true);
        expect(mocks.log.mock.calls.some(([level, name, ...args]) =>
            level === 'error' && name === 'support-access.purge.overdue' && !args.length)).toBe(true);
    });

    it('fails visibly and can retry after a database error', async () => {
        mocks.query.mockRejectedValueOnce(new Error()).mockResolvedValue({ rows: [{ overdue: false, removed: '0' }] });
        expect((await run()).status).toBe(503);
        expect(mocks.log.mock.calls.some(([, name]) => name === 'support-access.purge.failed')).toBe(true);
        expect((await run()).status).toBe(200);
    });

    it('signals a missed slot even with no overdue rows and clears after recovery', async () => {
        mocks.query.mockResolvedValueOnce({ rows: [{ missed: true, overdue: false, removed: '0' }] })
            .mockResolvedValueOnce({ rows: [{ missed: false, overdue: false, removed: '0' }] });
        expect((await run()).status).toBe(200);
        expect((await run()).status).toBe(200);
        expect(mocks.log.mock.calls.filter(([, name]) => name === 'support-access.purge.missed'))
            .toEqual([['error', 'support-access.purge.missed']]);
    });
});
