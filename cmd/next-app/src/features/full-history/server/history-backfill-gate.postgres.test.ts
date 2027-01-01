import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createBackfillStore, type BackfillStore } from '@/lib/history-archive/backfill-history';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../../db-migrations/', import.meta.url);

/**
 * public.history_backfill_due() (the *_full_history_opt_in.sql migration) is the pg_cron gate for
 * /api/cron/backfill-history. It must select the same sites as findSites; these tests keep them in step.
 */
describe.skipIf(!socket)('history backfill gate on private local PostgreSQL', { timeout: 60000 }, () => {
  let pool: Pool;
  let admin: Pool;
  let store: BackfillStore;
  const database = `history_backfill_gate_test_${randomUUID().replaceAll('-', '')}`;
  const now = new Date('2026-12-01T18:00:00Z');

  const due = async (at: Date) =>
    (await pool.query<{ due: boolean }>('SELECT public.history_backfill_due($1) AS due', [at])).rows[0].due;
  const found = async (at: Date) => (await store.findSites(at, { limit: 10, siteIds: null })).map(s => s.siteId);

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
    // Applied twice: the migration must be idempotent (its cron block is skipped without pg_cron).
    const gate = readdirSync(migrationDir).find(n => n.endsWith('_full_history_opt_in.sql'));
    if (!gate) throw new Error('Missing migration _full_history_opt_in.sql');
    await apply(gate);
    await apply(gate);
    store = createBackfillStore(pool);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "SiteHistoryBackfill", "EnergyDayArchive", "Tariff", "TariffEffectivePeriod" CASCADE;
      DELETE FROM "Site"; DELETE FROM "User";`);
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
  });

  /** One site with every prerequisite, opted in or not; each option removes one prerequisite. */
  async function seed(id: string, o: {
    optIn?: boolean; started?: boolean; plan?: boolean; day?: boolean; user?: Record<string, unknown>;
  } = {}) {
    const { optIn = false, started = false, plan = true, day = true, user = {} } = o;
    const row = { is_active: true, refresh_token: 'token', auth_status: 'active', tesla_refresh_state: 'ready',
      tesla_history_retry_after: null, ...user };
    const cols = Object.keys(row);
    await pool.query(`INSERT INTO "User" (id, ${cols.map(c => `"${c}"`).join(', ')})
      VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})`, [`u-${id}`, ...Object.values(row)]);
    await pool.query(`INSERT INTO "Site" (id, timezone, installed, user_id, history_opted_in_at)
      VALUES ($1, 'America/Chicago', '2024-01-10T06:00:00Z', $2, $3)`, [id, `u-${id}`, optIn ? '2026-11-30T12:00:00Z' : null]);
    if (plan) await pool.query(`INSERT INTO "Tariff" (id, site_id) VALUES ((SELECT coalesce(max(id), 0) + 1 FROM "Tariff"), $1)`, [id]);
    if (day) await pool.query(`INSERT INTO "EnergyDayArchive" VALUES ($1, '2026-06-01T05:00:00Z', '2026-06-02T05:00:00Z', 'complete', NULL)`, [id]);
    if (started) await pool.query(`INSERT INTO "SiteHistoryBackfill" (site_id, checked_from) VALUES ($1, '2026-05-01')`, [id]);
  }

  it('skips a ready site nobody opted in', async () => {
    await seed('ready');
    expect(await found(now)).toEqual([]);
    expect(await due(now)).toBe(false);
  });

  it('walks a ready site once it is opted in', async () => {
    await seed('ready', { optIn: true });
    expect(await found(now)).toEqual(['ready']);
    expect(await due(now)).toBe(true);
  });

  it('keeps walking a site whose walk already started', async () => {
    await seed('started', { started: true });
    expect(await found(now)).toEqual(['started']);
    expect(await due(now)).toBe(true);
  });

  it('needs a rate plan, a stored day and a usable connection', async () => {
    const missing: Array<[string, Parameters<typeof seed>[1]]> = [
      ['no-plan', { optIn: true, plan: false }],
      ['no-day', { optIn: true, day: false }],
      ['revoked', { optIn: true, user: { auth_status: 'revoked' } }],
      ['reconnect', { optIn: true, user: { tesla_refresh_state: 'reconnect_required' } }],
      ['tokenless', { optIn: true, user: { refresh_token: '' } }],
      ['inactive', { optIn: true, user: { is_active: false } }],
      ['rate-limited', { optIn: true, user: { tesla_history_retry_after: '2026-12-01T19:00:00Z' } }],
    ];
    for (const [id, options] of missing) {
      await pool.query(`TRUNCATE "SiteHistoryBackfill", "EnergyDayArchive", "Tariff", "TariffEffectivePeriod" CASCADE;
        DELETE FROM "Site"; DELETE FROM "User";`);
      await seed(id, options);
      expect(await found(now), id).toEqual([]);
      expect(await due(now), id).toBe(false);
    }
  });

  it('gives the same answer as findSites for each opt-in state of one site', async () => {
    await seed('site-1');
    for (const optIn of [false, true]) {
      await pool.query(`UPDATE "Site" SET history_opted_in_at = $1 WHERE id = 'site-1'`,
        [optIn ? '2026-11-30T12:00:00Z' : null]);
      const ids = await found(now);
      expect(ids.length > 0, `opt-in ${optIn}`).toBe(optIn);
      expect(await due(now), `opt-in ${optIn}`).toBe(ids.length > 0);
    }
  });
});
