import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { memberLabel } from './member-identity';
import { memberDevices } from '@/features/trmnl/server/trmnl-devices';
import { sharedHome } from './shared-home';
import { EvCalendarRepo } from '@/features/ev-calendar/server/ev-calendar-repo';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ pool: { query } }));
vi.mock('./token-crypto', () => ({}));

it('masks addresses for both member lists and deletion review', () => {
    expect(memberLabel({ name: 'Rae', email: 'rae@example.test' })).toBe('Rae · r***@e***');
    expect(memberLabel({ name: 'rae@example.test', email: null })).toBe('Another member');
});

it('projects shared trips to exactly three fields and excludes ended trips', async () => {
    query.mockResolvedValueOnce({ rows: [{ name: 'Rae', email: 'rae@example.test' }] })
        .mockResolvedValueOnce({ rows: [{ label: 'Calendar' }] })
        .mockResolvedValueOnce({ rows: [{ departure: new Date(0), vehicle: 'Car', energy: null, miles: 29.7, driving: null, charging: null, title: 'private' }] });
    const summary = await sharedHome('home', 'other');
    expect(summary.trips[0].energy).toBeCloseTo(10);
    expect(Object.keys(summary.trips[0]).sort()).toEqual(['departure', 'energy', 'vehicle']);
    expect(summary.integrations).toEqual(['Calendar']);
    expect(summary.members).toEqual(['Rae · r***@e***']);
    const sql = query.mock.calls[2][0] as string;
    expect(sql.includes('t.distance_miles IS NOT NULL')).toBe(true);
    expect(sql.includes('t.estimated_wall_kwh IS NOT NULL')).toBe(false);
    expect(sql.includes('s.created_by_user_id <> $2 AND t.end_at > now()')).toBe(true);
});

it('restricts editable settings and maps to the connecting member', async () => {
    const row = { id: 1, site_id: 'home', installed_by_user_id: 'owner', uuid: 'device',
        plugin_setting_id: 2, created_at: new Date(), json: { unrelated: true } };
    expect(memberDevices([row], 'other').length).toBe(0);
    expect(JSON.stringify(memberDevices([row], 'owner')).includes('unrelated')).toBe(false);
    const statements: string[] = [];
    const client = {
        query: async (sql: string, args: unknown[] = []) => {
            if (/created_by_user_id/.test(sql) && args.at(-1) === 'other') statements.push(sql);
            return { rows: [], rowCount: 0 };
        },
        release() {},
    };
    const repo = new EvCalendarRepo({ ...client, connect: async () => client } as unknown as Pool, undefined, 'other');
    await expect(repo.createSubscription('home', {
        createdByUserId: 'owner', label: 'Calendar', url: 'https://example.test',
    })).rejects.toThrow('Sign in');
    await repo.listSubscriptions('home');
    await repo.listSubscriptionsForSync('home');
    await repo.listTripForecasts('home');
    expect(await repo.updateTrip('home', 1, { excluded: true })).toBe(false);
    expect(await repo.updateTrip('home', 1, { chainOverride: true })).toBe(false);
    expect(await repo.ignoreTripLocation('home', 1, 'Place')).toBeNull();
    expect(await repo.updateSubscription('home', 'calendar', { taggedOnly: true })).toBeNull();
    expect(await repo.deleteSubscription('home', 'calendar')).toBe(false);
    expect(statements.filter(sql => !sql.includes('SET last_parsed_at')).length).toBe(8);
});

it('ties cleanup to the departing membership and preserves other home grants', () => {
    const sql = readFileSync('db-migrations/20261220183000_shared_home_privacy.sql', 'utf8');
    expect(sql.match(/REFERENCES "SiteMember"\(site_id, user_id\) ON DELETE CASCADE/g)?.length).toBe(3);
    expect(sql.includes('AFTER DELETE ON "SiteMember"')).toBe(true);
    expect(sql.includes('g.user_id = OLD.user_id AND gs.site_id = OLD.site_id')).toBe(true);
    const trips = readFileSync('db-migrations/20261207101627_add_calendar_ev_forecast.sql', 'utf8');
    expect(trips.includes('REFERENCES "SiteCalendarSubscription"(id) ON DELETE CASCADE')).toBe(true);
});
