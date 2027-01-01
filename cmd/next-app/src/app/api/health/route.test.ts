import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const query = vi.fn();
    const isUserAdmin = vi.fn();
    return {
        query,
        isUserAdmin
    };
});

vi.mock('@/lib/db', () => ({
    pool: {
        query: mocks.query
    }
}));

vi.mock('@/lib/auth-checks', () => ({
    isUserAdmin: mocks.isUserAdmin
}));

const log = vi.hoisted(() => vi.fn());
vi.mock('@/lib/observability', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/observability')>(), logEvent: log,
}));

import { healthResponse } from '@/features/health/contracts/health';
import { GET } from './route';

describe('/api/health', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isUserAdmin.mockResolvedValue(false);
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('FROM "BatteryHold"')) {
                return { rows: [{ expired: 0, stale: 0, uncertain: 0 }] };
            }
            if (sql.includes('SELECT NOW()')) {
                return { rows: [{ time: '2026-07-04 12:00:00' }] };
            }
            if (sql.includes('FROM "Site"')) {
                return { rows: [{ count: '2' }] };
            }
            if (sql.includes('FROM "EnergyDayArchive"')) {
                return { rows: [{ count: '40' }] };
            }
            return { rows: [] };
        });
    });

    it('returns minimal status for non-admin callers without leaking internal details', async () => {
        mocks.isUserAdmin.mockResolvedValue(false);

        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(response.status).toBe(200);
        const body = await response.json();

        expect(body).toEqual({ status: 'ok' });
        const storage = mocks.query.mock.calls.map(([sql]) => String(sql)).filter(sql => /FROM "(Site|EnergyDayArchive)"/.test(sql));
        expect(storage).toHaveLength(2);
        expect(storage.every(sql => sql.includes('LIMIT 1') && !sql.includes('COUNT'))).toBe(true);
        expect(body.database).toBeUndefined();
        expect(body.schema).toBeUndefined();
        expect(body.env).toBeUndefined();
        expect(log).toHaveBeenCalledWith('info', 'battery-hold.watchdog.ok');
    });

    it.each(['expired', 'stale', 'uncertain', 'verificationLate'])('reports %s privately without changing the public health response', async reason => {
        const counts = { expired: 0, stale: 0, uncertain: 0, [reason]: 1 };
        mocks.query.mockImplementation(async (sql: string) => sql.includes('FROM "BatteryHold"')
            ? { rows: [counts] } : { rows: [{ time: 'now', count: '0' }] });
        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(await response.json()).toEqual({ status: 'ok' });
        expect(log).toHaveBeenCalledWith('warn', 'battery-hold.watchdog.overdue', counts);
    });

    it('reports a failed checker separately from a clean sample and omits raw errors', async () => {
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('FROM "BatteryHold"')) throw new Error('private database error');
            return { rows: [{ time: 'now', count: '0' }] };
        });
        await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(log.mock.calls).toEqual([['error', 'battery-hold.watchdog.failed']]);
    });

    it('returns sanitized 503 response on database connection error for non-admin callers', async () => {
        mocks.isUserAdmin.mockResolvedValue(false);
        mocks.query.mockRejectedValue(new Error('FATAL: connection to server postgres.internal.host failed'));
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(response.status).toBe(503);
        const body = await response.json();

        expect(body).toEqual({ status: 'error' });
        expect(JSON.stringify(body)).not.toContain('postgres.internal.host');
        expect(consoleSpy).toHaveBeenCalled();
    });

    it('returns 503 error for non-admin callers when schema query fails', async () => {
        mocks.isUserAdmin.mockResolvedValue(false);
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes('SELECT NOW()')) {
                return { rows: [{ time: '2026-07-04 12:00:00' }] };
            }
            if (sql.includes('FROM "Site"')) {
                throw new Error('relation "Site" does not exist');
            }
            return { rows: [] };
        });
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(response.status).toBe(503);
        const body = await response.json();

        expect(body).toEqual({ status: 'error' });
        expect(consoleSpy).toHaveBeenCalled();
    });

    it('safely handles auth lookup failure during DB outage and returns 503 instead of 500', async () => {
        mocks.isUserAdmin.mockRejectedValue(new Error('DB connection failed during auth check'));
        mocks.query.mockRejectedValue(new Error('DB connection failed during health check'));
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(response.status).toBe(503);
        const body = await response.json();

        expect(body).toEqual({ status: 'error' });
        expect(warnSpy).toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalled();
    });

    it('returns detailed diagnostics for authenticated admin callers', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);

        const response = await GET(new Request('https://gridsquirrel.app/api/health'));
        expect(response.status).toBe(200);
        const body = await response.json();

        expect(healthResponse.parse(body)).toEqual(body);
        expect(body.database.status).toBe('ok');
        expect(body.database.message).toContain('Connected. Server time:');
        expect(body.schema.status).toBe('ok');
        expect(body.schema.details).toEqual({
            sites: 2,
            energyDays: 40
        });
        // Day records are the history; raw rows are a transitional write buffer.
        expect(mocks.query.mock.calls.some(([sql]) => String(sql).includes('"EnergyData"'))).toBe(false);
        expect(body.env.status).toBe('ok');
        expect(body.env.details.hasDbUrl).toBeDefined();
    });
});
