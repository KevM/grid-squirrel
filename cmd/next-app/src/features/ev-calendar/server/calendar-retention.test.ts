import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { runCalendarRetention } from './calendar-retention';

vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/token-crypto', () => ({}));
vi.mock('@/lib/emergency-controls', () => ({}));
vi.mock('./apple-maps-client', () => ({}));
vi.mock('./ics-fetch', () => ({}));

const now = Date.UTC(2030, 0, 1, 12);

function fixture(sites: string[], markerFails = false, failSql = '') {
    const statements: string[] = [];
    const charges: unknown[] = [];
    let pending = true;
    const query = async (sql: string, args: unknown[] = []) => {
        statements.push(sql);
        if (failSql && sql.includes(failSql)) throw new Error('lock timeout');
        if (markerFails && sql.includes('SET prune_retry_at')) throw new Error('marker timeout');
        if (sql.startsWith('SELECT site_id')) {
            expect(sql).toContain('end_at <= $1');
            expect(args).toEqual([new Date(now)]);
            return { rows: sites.map(site_id => ({ site_id })) };
        }
        if (sql.includes('FOR UPDATE')) return { rows: [{ created_at: new Date(0) }] };
        if (sql.startsWith('SELECT') && sql.includes('FROM "SiteLoadProfile"')) return { rows: [{
            id: 'car', kind: 'car', created_at: new Date(0), updated_at: new Date(0),
            car_settings: { capacityKwh: 50, initialStateOfCharge: 80, chargingEfficiency: 0.9, dailyBaselineMiles: 0 },
        }] };
        if (sql.startsWith('SELECT event_uid_hash') && pending) return { rows: [{
            event_uid_hash: 'stop', vehicle_job_id: 'car', start_at: new Date(now - 1000),
            end_at: new Date(now), estimated_wall_kwh: 10, return_wall_kwh: 0, excluded: false, skip_reason: null,
        }] };
        if (sql.startsWith('DELETE FROM "SiteCalendarTripForecast"')) {
            expect(sql).toContain('site_id = $1 AND end_at <= $2');
            expect(args[1]).toEqual(new Date(now));
            return { rowCount: Number(pending) };
        }
        if (sql.includes('INSERT INTO "VehicleSocSnapshot"')) {
            if (args[0] === 'failed') throw new Error('write failed');
            charges.push(args[2]);
        }
        if (sql === 'COMMIT') pending = false;
        return { rows: [], rowCount: 1 };
    };
    const db = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
    return { statements, charges, run: () => runCalendarRetention(db, () => now) };
}

it('rolls back a failed deduction, continues, and consumes a chained stop once despite overlapping selections', async () => {
    const { run, statements, charges } = fixture(['failed', 'home', 'home']);
    expect(await run()).toMatchObject({ checked: 3, failed: 1, deleted: 1 });
    expect(charges).toEqual([62]);
    expect(statements.filter(s => ['ROLLBACK', 'COMMIT'].includes(s))).toEqual(['ROLLBACK', 'COMMIT', 'COMMIT', 'COMMIT']);
    expect(statements.filter(s => s.includes('SET updated_at = clock_timestamp()'))).toHaveLength(1);
    expect(statements.some(s => s.includes('max(return_at)') && s.includes('return_at > $2'))).toBe(true);
    expect(statements.some(s => s.includes('last_parsed_at'))).toBe(false);
});

it('clears expired availability and historical hashes even without active calendars, leaving ambiguous places alone', async () => {
    const { run, statements } = fixture([]);
    expect(await run()).toMatchObject({ checked: 0, clearedReturns: 1, legacyRemoved: 1 });
    expect(statements.join(' ')).toContain('SELECT ctid FROM "SiteCalendarReturn" WHERE available_at <= $1 FOR UPDATE SKIP LOCKED');
    expect(statements.join(' ')).toContain('DELETE FROM "SiteProcessedCalendarTrip"');
    expect(statements.join(' ')).not.toContain('SiteIgnoredLocation');
});

it('continues independent cleanup when both pruning and its retry marker fail', async () => {
    const { run, statements } = fixture(['failed', 'home'], true);
    expect(await run()).toEqual({ checked: 2, failed: 1, deleted: 1, clearedReturns: 1, legacyRemoved: 1 });
    expect(statements.some(s => s.includes('SET prune_retry_at'))).toBe(true);
});

it.each(['UPDATE "SiteLoadProfile"', 'DELETE FROM "SiteProcessedCalendarTrip"'])(
    'reports a failed %s and still runs the independent cleanup', async sql => {
        const { run } = fixture([], false, sql);
        const result = await run();
        expect(result.failed).toBe(1);
        expect(result.clearedReturns).toBe(sql.startsWith('UPDATE') ? 0 : 1);
        expect(result.legacyRemoved).toBe(sql.startsWith('DELETE') ? 0 : 1);
    },
);

it('reports an unavailable trip list and still clears returns and legacy hashes', async () => {
    const { run } = fixture([], false, 'SELECT site_id');
    expect(await run()).toEqual({ checked: 0, failed: 1, deleted: 0, clearedReturns: 1, legacyRemoved: 1 });
});
