import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { isFullHistoryEnabled, optInFullHistory } from './opt-in';

const logs = vi.hoisted(() => ({ logEvent: vi.fn() }));
vi.mock('@/lib/observability', async importOriginal => ({ ...(await importOriginal<object>()), logEvent: logs.logEvent }));

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../../db-migrations/', import.meta.url);
const now = new Date('2026-12-01T18:00:00Z'); // 12:00 on 2026-12-01 in America/Chicago

describe.skipIf(!socket)('optInFullHistory on private local PostgreSQL', { timeout: 60000 }, () => {
  let pool: Pool;
  let admin: Pool;
  const database = `opt_in_test_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
      || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
    admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
    await admin.query(`CREATE DATABASE ${database}`);
    pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 3 });
    await pool.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        END $$;
      CREATE TABLE "User" (id text PRIMARY KEY, tesla_history_retry_after timestamptz,
        is_active boolean DEFAULT true, refresh_token text DEFAULT 'token', auth_status text DEFAULT 'active',
        tesla_refresh_state text DEFAULT 'ready');
      CREATE TABLE "Site" (id text PRIMARY KEY, timezone text, installed timestamptz NOT NULL, user_id text,
        tesla_connection_user_id text, history_backfill_from timestamptz);
      CREATE TABLE "Tariff" (id int PRIMARY KEY, site_id text, is_current boolean NOT NULL DEFAULT true);
      CREATE TABLE "TariffEffectivePeriod" (id int PRIMARY KEY, site_id text, tariff_id int);
      CREATE TABLE "EnergyDayArchive" (site_id text, day_start timestamptz, day_end timestamptz, status text, payload bytea,
        PRIMARY KEY (site_id, day_start));`);
    const apply = async (name: string) => pool.query(readFileSync(new URL(name, migrationDir), 'utf8'));
    await apply('20261201080355_history_backfill.sql');
    const gate = readdirSync(migrationDir).find(n => n.endsWith('_full_history_opt_in.sql'));
    if (!gate) throw new Error('Missing migration _full_history_opt_in.sql');
    await apply(gate);
  });

  beforeEach(async () => {
    logs.logEvent.mockClear();
    await pool.query(`TRUNCATE "SiteHistoryBackfill", "EnergyDayArchive", "Tariff", "TariffEffectivePeriod" CASCADE;
      DELETE FROM "Site"; DELETE FROM "User";`);
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
  });

  /** A site with every prerequisite and qualified activity: available unless an option removes one. */
  async function seed(id: string, o: {
    plan?: boolean; days?: Array<[string, string]>; user?: Record<string, unknown>;
    activeDays?: number; firstActiveOn?: string | null;
  } = {}) {
    const { plan = true, days = [['2026-06-01T05:00:00Z', 'complete']], user = {},
      activeDays = 10, firstActiveOn = '2026-11-01' } = o;
    const row = { is_active: true, refresh_token: 'token', auth_status: 'active', tesla_refresh_state: 'ready',
      tesla_history_retry_after: null, ...user };
    const cols = Object.keys(row);
    await pool.query(`INSERT INTO "User" (id, ${cols.map(c => `"${c}"`).join(', ')})
      VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [`u-${id}`, ...Object.values(row)]);
    await pool.query(`INSERT INTO "Site" (id, timezone, installed, user_id, first_active_on, active_days)
      VALUES ($1, 'America/Chicago', '2024-01-10T06:00:00Z', $2, $3, $4)`,
      [id, `u-${id}`, firstActiveOn, activeDays]);
    if (plan) await pool.query(`INSERT INTO "Tariff" (id, site_id) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM "Tariff"), $1)`, [id]);
    for (const [dayStart, status] of days) {
      await pool.query(`INSERT INTO "EnergyDayArchive" VALUES ($1, $2, $2::timestamptz + interval '1 day', $3, NULL)`,
        [id, dayStart, status]);
    }
  }

  async function optedInAt(id: string): Promise<Date | null> {
    const { rows } = await pool.query<{ history_opted_in_at: Date | null }>(
      'SELECT history_opted_in_at FROM "Site" WHERE id = $1', [id]);
    return rows[0]?.history_opted_in_at ?? null;
  }

  it('opts in an available site and starts loading', async () => {
    await seed('site-1');
    const access = await optInFullHistory(pool, 'site-1', now);
    expect(access).toMatchObject({ state: 'loading', activeDays: 10, blockedBy: null });
    expect(await optedInAt('site-1')).toEqual(now);
  });

  it('changes nothing in any other state', async () => {
    await seed('locked', { activeDays: 3 });
    await seed('tesla', { user: { tesla_refresh_state: 'reconnect_required' } });
    await seed('covered', { days: [['2024-01-09T06:00:00Z', 'complete']] });

    expect(await optInFullHistory(pool, 'locked', now)).toMatchObject({ state: 'locked' });
    expect(await optInFullHistory(pool, 'tesla', now)).toMatchObject({ state: 'locked', blockedBy: 'tesla' });
    expect(await optInFullHistory(pool, 'covered', now)).toMatchObject({ state: 'covered' });

    expect(await optedInAt('locked')).toBeNull();
    expect(await optedInAt('tesla')).toBeNull();
    expect(await optedInAt('covered')).toBeNull();
    expect(logs.logEvent).not.toHaveBeenCalled();
  });

  it('a retry neither moves the opt-in time nor logs twice', async () => {
    await seed('site-1');
    await optInFullHistory(pool, 'site-1', now);
    const retried = await optInFullHistory(pool, 'site-1', new Date('2026-12-01T19:00:00Z'));

    expect(retried).toMatchObject({ state: 'loading' });
    expect(await optedInAt('site-1')).toEqual(now);
    expect(logs.logEvent).toHaveBeenCalledTimes(1);
    expect(logs.logEvent).toHaveBeenCalledWith('info', 'site.history.opted-in', { siteId: 'site-1', activeDays: 10 });
  });

  it('is null for a site that does not exist', async () => {
    expect(await optInFullHistory(pool, 'missing', now)).toBeNull();
  });

  it('enables full history after an opt-in or once the walk has started, not before', async () => {
    await seed('plain');
    await seed('opted');
    await seed('walking');
    await pool.query(`UPDATE "Site" SET history_opted_in_at = $1 WHERE id = 'opted'`, [now]);
    await pool.query(`INSERT INTO "SiteHistoryBackfill" (site_id, checked_from) VALUES ('walking', '2026-05-01')`);

    expect(await isFullHistoryEnabled(pool, 'plain')).toBe(false);
    expect(await isFullHistoryEnabled(pool, 'opted')).toBe(true);
    expect(await isFullHistoryEnabled(pool, 'walking')).toBe(true);
    expect(await isFullHistoryEnabled(pool, 'missing')).toBe(false);
  });
});
