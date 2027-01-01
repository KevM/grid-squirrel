import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { readHistoryAccess } from './history-access';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../../db-migrations/', import.meta.url);
const now = new Date('2026-12-01T18:00:00Z'); // 12:00 on 2026-12-01 in America/Chicago

describe.skipIf(!socket)('readHistoryAccess on private local PostgreSQL', { timeout: 60000 }, () => {
  let pool: Pool;
  let admin: Pool;
  const database = `history_access_test_${randomUUID().replaceAll('-', '')}`;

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
    timezone?: string | null; activeDays?: number; firstActiveOn?: string | null;
  } = {}) {
    const { plan = true, days = [['2026-06-01T05:00:00Z', 'complete']], user = {}, timezone = 'America/Chicago',
      activeDays = 10, firstActiveOn = '2026-11-01' } = o;
    const row = { is_active: true, refresh_token: 'token', auth_status: 'active', tesla_refresh_state: 'ready',
      tesla_history_retry_after: null, ...user };
    const cols = Object.keys(row);
    await pool.query(`INSERT INTO "User" (id, ${cols.map(c => `"${c}"`).join(', ')})
      VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [`u-${id}`, ...Object.values(row)]);
    await pool.query(`INSERT INTO "Site" (id, timezone, installed, user_id, first_active_on, active_days)
      VALUES ($1, $2, '2024-01-10T06:00:00Z', $3, $4, $5)`,
      [id, timezone, `u-${id}`, firstActiveOn, activeDays]);
    if (plan) await pool.query(`INSERT INTO "Tariff" (id, site_id) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM "Tariff"), $1)`, [id]);
    for (const [dayStart, status] of days) {
      await pool.query(`INSERT INTO "EnergyDayArchive" VALUES ($1, $2, $2::timestamptz + interval '1 day', $3, NULL)`,
        [id, dayStart, status]);
    }
  }

  it('is available once the columns say qualified and the walk could run', async () => {
    await seed('site-1', { activeDays: 0, firstActiveOn: null });
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({ state: 'locked', activeDays: 0, blockedBy: null });
    await pool.query(`UPDATE "Site" SET active_days = 10, first_active_on = '2026-11-01' WHERE id = 'site-1'`);
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({
      state: 'available', activeDays: 10, blockedBy: null, historyStart: '2024-01-10', loadedBack: '2026-06-01',
    });
  });

  it('blocks on tesla when the connection needs a reconnect', async () => {
    await seed('site-1', { user: { tesla_refresh_state: 'reconnect_required' } });
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({ state: 'locked', blockedBy: 'tesla' });
  });

  it('blocks on no_data when only empty day records are stored', async () => {
    await seed('site-1', { days: [['2026-06-01T05:00:00Z', 'empty'], ['2026-06-02T05:00:00Z', 'empty']] });
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({
      state: 'locked', blockedBy: 'no_data', loadedBack: null,
    });
  });

  it('checks tesla before the rate plan and the rate plan before the stored data', async () => {
    await seed('both', { plan: false, user: { tesla_refresh_state: 'reconnect_required' } });
    await seed('plan', { plan: false, days: [['2026-06-01T05:00:00Z', 'empty']] });
    expect(await readHistoryAccess(pool, 'both', now)).toMatchObject({ blockedBy: 'tesla' });
    expect(await readHistoryAccess(pool, 'plan', now)).toMatchObject({ blockedBy: 'rate_plan' });
  });

  it('is null for a site without a timezone or a site that does not exist', async () => {
    await seed('no-zone', { timezone: null });
    expect(await readHistoryAccess(pool, 'no-zone', now)).toBeNull();
    expect(await readHistoryAccess(pool, 'missing', now)).toBeNull();
  });

  it('reports the walk progress while it runs, and completedAt once the walk finished', async () => {
    // Installed 2023-11-28 (local), so the history starts there; 2023-11-28 to 2026-11-28 is 1096 days.
    await seed('site-1', { days: [['2026-06-01T05:00:00Z', 'complete']] });
    await pool.query(`UPDATE "Site" SET installed = '2023-11-28T06:00:00Z' WHERE id = 'site-1'`);
    await pool.query(`INSERT INTO "SiteHistoryBackfill" (site_id, checked_from, started_from)
      VALUES ('site-1', '2025-11-28', '2026-11-28')`);
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({
      state: 'loading', historyStart: '2023-11-28', progress: 0.33, completedAt: null,
    });

    await pool.query(`UPDATE "SiteHistoryBackfill" SET checked_from = '2023-11-28', finished_at = '2026-12-10T12:00:00Z'
      WHERE site_id = 'site-1'`);
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({
      state: 'covered', progress: null, completedAt: '2026-12-10T12:00:00.000Z',
    });
  });

  it('reports no progress before a walk row exists', async () => {
    await seed('site-1');
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({ state: 'available', progress: null });
    await pool.query(`INSERT INTO "SiteHistoryBackfill" (site_id, checked_from) VALUES ('site-1', '2026-11-28')`);
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({ state: 'loading', progress: null });
  });

  it('reports loadedBack as the site-local day of the oldest stored day', async () => {
    // 06:00Z is local midnight in January (CST); 2026-01-15T00:00 local is 2026-01-15T06:00Z.
    await seed('site-1', { days: [['2026-01-15T06:00:00Z', 'complete'], ['2026-06-01T05:00:00Z', 'complete']] });
    expect(await readHistoryAccess(pool, 'site-1', now)).toMatchObject({ loadedBack: '2026-01-15' });
  });
});
