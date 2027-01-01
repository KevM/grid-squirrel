import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { EvCalendarRepo } from './ev-calendar-repo';

vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/lib/token-crypto', () => ({}));

const now = new Date('2030-01-01T12:00:00Z');

it('hides ended trips even before the next reconciliation', async () => {
    const query = vi.fn(async (sql: string, args: unknown[]) => {
        expect(sql.includes('end_at > $3')).toBe(true);
        expect(args[2] === now).toBe(true);
        return { rows: [] };
    });
    await new EvCalendarRepo({ query } as unknown as Pool, () => now).listTripForecasts('home');
    expect(query.mock.calls.length).toBe(1);
});

it.each([
    { estimated: 10, miles: 27, efficiency: 3 },
    { estimated: null, miles: 29.7, efficiency: null },
])('deducts finished trips before unsubscribe with efficiency $efficiency', async ({ estimated, miles, efficiency }) => {
    const statements: string[] = [];
    const query = async (sql: string, args: unknown[] = []) => {
        statements.push(sql);
        if (sql.includes('ORDER BY id FOR UPDATE')) return { rows: [
            { id: 'calendar', created_at: now },
            { id: 'older', created_at: new Date(0) },
        ] };
        if (sql.includes('FROM "SiteCalendarTripForecast"')) {
            expect(sql.includes('site_id = $1 AND end_at <= $2')).toBe(true);
            expect(args[1] === now).toBe(true);
            if (sql.startsWith('SELECT')) return { rows: [{
                event_uid_hash: 'event', vehicle_job_id: 'car', start_at: new Date(1000),
                end_at: now, distance_miles: miles, estimated_wall_kwh: estimated, return_wall_kwh: null, excluded: false, skip_reason: null,
            }] };
        }
        if (sql.includes('INSERT INTO "VehicleSocSnapshot"')) {
            expect(args[2]).toBe(62);
            expect(args.includes('event')).toBe(false);
        }
        return { rows: [], rowCount: 1 };
    };
    const db = { connect: async () => ({ query, release() {} }) } as unknown as Pool;
    const removed = await new EvCalendarRepo(db).deleteSubscription('home', 'calendar', { now, cars: [{
        jobId: 'car', capacityKwh: 50, initialStateOfCharge: 80,
        driving: { chargingEfficiency: 0.9, efficiencyMiPerKwh: efficiency, dailyBaselineMiles: 0,
            comfortFloorPct: 20, calendarTags: [], isDefaultCalendarCar: true },
    }] });
    expect(removed).toBe(true);
    expect(statements.some(sql => sql.includes('MIN(created_at)'))).toBe(false);
    expect(statements.filter(sql => /^(DELETE|INSERT|COMMIT)/.test(sql)).map(sql => sql.split(' ')[2] ?? sql))
        .toEqual(['"SiteCalendarTripForecast"', '"SiteProcessedCalendarTrip"', '"VehicleSocSnapshot"', '"SiteCalendarSubscription"', 'COMMIT']);
});
