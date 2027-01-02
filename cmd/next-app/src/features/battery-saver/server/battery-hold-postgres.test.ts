import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { restoreBattery, type RestoreDeps } from './battery-hold-service';
import { verifyBatteryReserves } from './battery-reserve-verification';
import { TeslaAuthError } from '@/lib/tesla-fleet-errors';

const readback = vi.hoisted(() => ({ create: vi.fn(), event: vi.fn() }));
vi.mock('@/lib/tesla-client-factory', () => ({ createTeslaClientForSite: readback.create }));
vi.mock('@/lib/observability', async original => ({
  ...await original<typeof import('@/lib/observability')>(), logEvent: readback.event,
}));

const local = vi.hoisted(() => ({ database: undefined as unknown as import('pg').Pool }));
vi.mock('@/lib/db', () => ({ pool: { query: (...args: unknown[]) => Reflect.apply(local.database.query, local.database, args) } }));
import { BatteryHoldRepo } from './battery-hold-repo';
const socket = process.env.BATTERY_HOLD_TEST_SOCKET;
const safeSocket = socket && /^\/(?:private\/)?tmp\/battery-hold-pg-[a-zA-Z0-9]+$/.test(socket);
if (socket && !safeSocket) throw new Error('Battery hold tests require a disposable private local socket');
describe.skipIf(!safeSocket)('BatteryHold isolated PostgreSQL claims', () => {
  let repo: BatteryHoldRepo;
  let id: number;
  beforeAll(async () => {
    local.database = new Pool({ host: socket, port: 55440, user: process.env.USER, database: 'postgres', max: 5 });
    await local.database.query('CREATE TABLE "Site" (id text PRIMARY KEY)');
    for (const migration of ['20260525000000_add_battery_hold.sql', '20260525010000_battery_hold_enhancements.sql', '20260525020000_add_cancelled_observed_reserve.sql', '20261002135116_battery_hold_monitoring.sql', '20261014133344_battery_hold_monitor_claim.sql', '20261218181607_battery_reserve_verification.sql']) {
      await local.database.query(await readFile(`db-migrations/${migration}`, 'utf8'));
    }
    // BatteryHold.started_by_user_id comes from the SiteMember migration, whose Site/User schema this fixture lacks.
    await local.database.query('ALTER TABLE "BatteryHold" ADD COLUMN IF NOT EXISTS started_by_user_id text');
    await local.database.query('ALTER TABLE "Site" ADD COLUMN tesla_hardware_id text');
    repo = new BatteryHoldRepo();
  });
  afterAll(async () => { await local.database?.end(); });
  beforeEach(async () => {
    await local.database.query('TRUNCATE "BatteryHold", "Site" CASCADE');
    await local.database.query(`INSERT INTO "Site" VALUES ('s')`);
    id = (await repo.createHold({ siteId: 's', originalReserve: 20, targetReserve: 100, parkedSoc: 90, baselineLoadW: 500, safetyExpiresAt: new Date() })).id;
  });
  it('detects missed checks, overdue deadlines and unresolved writes without the restore job', async () => {
    const clean = { expired: 0, stale: 0, uncertain: 0, verificationLate: 0 };
    expect(await repo.restoreHealth()).toEqual(clean);
    await local.database.query(`UPDATE "BatteryHold" SET created_at = now() - interval '20 minutes',
      safety_expires_at = now() - interval '9 minutes'`);
    expect(await repo.restoreHealth()).toEqual({ ...clean, stale: 1 });
    await local.database.query(`UPDATE "BatteryHold" SET monitoring = jsonb_build_object('checked_at', now()),
      safety_expires_at = now() - interval '11 minutes'`);
    expect(await repo.restoreHealth()).toEqual({ ...clean, expired: 1 });
    await local.database.query(`UPDATE "BatteryHold" SET safety_expires_at = now() + interval '1 hour',
      restore_attempted_at = now() - interval '11 minutes'`);
    expect(await repo.restoreHealth()).toEqual({ ...clean, uncertain: 1 });
    await local.database.query(`UPDATE "BatteryHold" SET status = 'restored'`);
    expect(await repo.restoreHealth()).toEqual(clean);
    await local.database.query('DELETE FROM "BatteryHold"');
    expect(await repo.restoreHealth()).toEqual(clean);
  });

  it('leases readbacks once, rejects late start results and stops polling after confirmation', async () => {
    const due = () => local.database.query(`UPDATE "BatteryHold" SET verify_due_at=now()-interval '1 minute'`);
    expect(await repo.claimReserveChecks()).toEqual([]);
    await due();
    const checks = (await Promise.all([repo.claimReserveChecks(), repo.claimReserveChecks()])).flat();
    expect(checks).toHaveLength(1);
    expect(checks[0].expected).toBe(100);
    await repo.markRestored(id, 'manual');
    expect(await repo.finishReserveCheck(checks[0], 'confirmed')).toBe(false);
    await due();
    const [restore] = await repo.claimReserveChecks();
    expect(restore.expected).toBe(20);
    expect(await repo.finishReserveCheck(restore, 'confirmed')).toBe(true);
    expect(await repo.claimReserveChecks()).toEqual([]);
  });

  it('ignores obsolete restore checks when another hold controls the Powerwall', async () => {
    await repo.markRestored(id, 'manual');
    await repo.createHold({ siteId: 's', originalReserve: 20, targetReserve: 70, parkedSoc: 70, baselineLoadW: 500, safetyExpiresAt: new Date() });
    await local.database.query(`UPDATE "BatteryHold" SET verify_due_at=now() WHERE id=$1`, [id]);
    expect(await repo.claimReserveChecks()).toEqual([]);
    expect((await local.database.query('SELECT verify_due_at FROM "BatteryHold" WHERE id=$1',[id])).rows[0].verify_due_at).toBeNull();
  });

  const forceDue = () => local.database.query(`UPDATE "BatteryHold" SET verify_due_at=now()-interval '11 minutes'
    WHERE verify_due_at IS NOT NULL`);

  it('recovers from a missed run and stale Tesla data after a restore without replaying it', async () => {
    await repo.markRestored(id, 'manual');
    const client = { getEnergySiteInfo: vi.fn().mockResolvedValueOnce({ backup_reserve_percent: 100 })
      .mockResolvedValue({ backup_reserve_percent: 20 }), setBackupReserve: vi.fn() };
    readback.create.mockResolvedValue(client);
    await forceDue();
    expect((await repo.restoreHealth()).verificationLate).toBe(1);
    await verifyBatteryReserves(repo);
    expect((await repo.restoreHealth()).verificationLate).toBe(0);
    await forceDue();
    await verifyBatteryReserves(repo);
    expect(readback.event).toHaveBeenLastCalledWith('info', 'battery-hold.reserve-confirmed',
      { operation: 'restore', attempt: 2, result: 'confirmed' });
    expect(client.setBackupReserve).not.toHaveBeenCalled();
  });

  it.each(['override', 'auth', 'timeout', 'invalid'])('bounds %s failures and alerts without writing', async scenario => {
    const client = { getEnergySiteInfo: vi.fn(), setBackupReserve: vi.fn() };
    client.getEnergySiteInfo.mockResolvedValue({ backup_reserve_percent: scenario === 'invalid' ? null : 45 });
    if (scenario === 'timeout') client.getEnergySiteInfo.mockRejectedValue(new Error('timeout'));
    readback.create.mockReset().mockResolvedValue(scenario === 'auth' ? null : client);
    for (let attempt = 1; attempt <= 4; attempt++) {
      await forceDue();
      await verifyBatteryReserves(repo);
    }
    expect(readback.create).toHaveBeenCalledTimes(3);
    expect(client.setBackupReserve).not.toHaveBeenCalled();
    expect(readback.event).toHaveBeenLastCalledWith('warn', 'battery-hold.reserve-unconfirmed', {
      operation: 'start', attempt: 3, result: scenario === 'override' ? 'mismatch' : scenario === 'invalid' ? 'invalid' : 'unavailable',
    });
    expect((await repo.getActiveHold('s'))?.id).toBe(id);
  });

  it('reconciles an applied write after a lost response and never repeats the command', async () => {
    const client = { getEnergySiteInfo: vi.fn().mockResolvedValue({ backup_reserve_percent: 20 }),
      setBackupReserve: vi.fn().mockRejectedValue(new Error('lost response')) };
    const deps: RestoreDeps = { client: client as unknown as RestoreDeps['client'], repo, siteId: 's', reason: 'manual' };
    expect((await restoreBattery(deps)).status).toBe('error');
    expect((await restoreBattery(deps)).status).toBe('ok');
    expect(client.setBackupReserve).toHaveBeenCalledTimes(1);
    expect(await repo.getActiveHold('s')).toBeNull();
  });

  it('preserves a homeowner override after an uncertain restore even past the retry window', async () => {
    const client = { getEnergySiteInfo: vi.fn().mockResolvedValue({ backup_reserve_percent: 45 }),
      setBackupReserve: vi.fn().mockRejectedValue(new Error('lost response')) };
    const deps: RestoreDeps = { client: client as unknown as RestoreDeps['client'], repo, siteId: 's', reason: 'manual' };
    expect((await restoreBattery(deps)).status).toBe('error');
    await local.database.query(`UPDATE "BatteryHold" SET restore_attempted_at=now()-interval '16 minutes'`);
    expect(await restoreBattery({ ...deps, reason: 'safety_timeout' })).toEqual({ status: 'reserve_changed', current: 45 });
    expect(client.setBackupReserve).toHaveBeenCalledTimes(1);
    await forceDue();
    expect(await repo.claimReserveChecks()).toEqual([]);
  });

  it('clears obsolete due checks without starving live due checks behind LIMIT 3', async () => {
    const db = local.database;
    for (let i = 0; i < 4; i += 1) {
      await db.query(`INSERT INTO "BatteryHold" (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, status, safety_expires_at, restored_at)
        VALUES ('s', 20, 100, 50, 500, 'restored', now() + interval '1 hour', now())`);
    }
    // Insert a newer hold on the same site so the 4 older rows (plus beforeEach's active row) are superseded and this row is live.
    const live = await db.query<{ id: string }>(`INSERT INTO "BatteryHold" (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, status, safety_expires_at, restored_at)
      VALUES ('s', 30, 100, 50, 500, 'restored', now() + interval '1 hour', now())
      RETURNING id::text`);
    await db.query(`UPDATE "BatteryHold" SET verify_due_at = now() - interval '10 minutes'`);

    const claimed = await repo.claimReserveChecks();
    expect(claimed.map(row => row.id)).toEqual([live.rows[0].id]);
    const staleDue = await db.query(`SELECT count(*)::int AS count FROM "BatteryHold" WHERE id <> $1 AND verify_due_at IS NOT NULL`, [live.rows[0].id]);
    expect(staleDue.rows[0].count).toBe(0);
  });

  it('only one of ten competing instances can own a hold', async () => {
    const wins = await Promise.all(Array.from({ length: 10 }, () => repo.claimHold(id, randomUUID())));
    expect(wins.filter(Boolean)).toHaveLength(1);
  });
  it('an expired owner cannot release or mutate its successor', async () => {
    const old = randomUUID(); const next = randomUUID();
    expect(await repo.claimHold(id, old)).toBe(true);
    await local.database.query(`UPDATE "BatteryHold" SET processing_expires_at=now()-interval '1 second' WHERE id=$1`, [id]);
    expect(await repo.claimHold(id, next)).toBe(true);
    await repo.releaseHold(id, old);
    expect(await repo.ownsHold(id, next)).toBe(true);
    expect(await repo.recordRestoreAttempt(id, old, 'manual')).toBe(false);
    expect(await repo.markRestored(id, 'manual', old)).toBe(false);
    expect(await repo.markCancelled(id, 'reserve_changed', 50, old)).toBe(false);
    expect(await repo.recordRestoreAttempt(id, next, 'manual')).toBe(true);
    expect(await repo.recordRestoreAttempt(id, next, 'manual')).toBe(false);
    expect(await repo.clearRestoreAttempt(id, old)).toBe(false);
    expect((await repo.getActiveHold('s'))?.restore_attempted_at).toBeInstanceOf(Date);
    expect(await repo.clearRestoreAttempt(id, next)).toBe(true);
    expect((await repo.getActiveHold('s'))?.restore_attempted_at).toBeNull();
    expect(await repo.recordRestoreAttempt(id, next, 'manual')).toBe(true);
  });
  it('allows an immediate post-reauth stop retry after a rejected command', async () => {
    const client = { getEnergySiteInfo: vi.fn().mockResolvedValue({ backup_reserve_percent: 100 }),
      setBackupReserve: vi.fn().mockRejectedValueOnce(new TeslaAuthError('Unauthorized', 401)).mockResolvedValueOnce({ Code: 200 }) };
    const deps: RestoreDeps = { client: client as unknown as RestoreDeps['client'], repo, siteId: 's', reason: 'manual' };
    expect((await restoreBattery(deps)).status).toBe('needs_reauth');
    const active = await repo.getActiveHold('s');
    expect(active?.restore_attempted_at).toBeNull();
    expect(active?.restore_reason).toBeNull();
    expect((await restoreBattery(deps)).status).toBe('ok');
    expect(client.setBackupReserve).toHaveBeenCalledTimes(2);
  });
  it('manual stop racing a monitor sends only one command', async () => {
    const owner = randomUUID(); await repo.claimHold(id, owner);
    const client = { getEnergySiteInfo: vi.fn().mockResolvedValue({ backup_reserve_percent: 100 }), setBackupReserve: vi.fn().mockResolvedValue({ Code: 200 }) };
    const deps: RestoreDeps = { client: client as unknown as RestoreDeps['client'], repo, siteId: 's', reason: 'manual' };
    const [monitor, manual] = await Promise.all([restoreBattery({ ...deps, expectedHoldId: id, leaseOwner: owner }), restoreBattery(deps)]);
    expect(monitor.status).toBe('ok'); expect(['error', 'no_active_hold']).toContain(manual.status);
    expect(client.setBackupReserve).toHaveBeenCalledTimes(1);
  });
  it('an old hold snapshot cannot restore a new hold on the same site', async () => {
    const owner = randomUUID(); await repo.claimHold(id, owner); await repo.markRestored(id, 'manual', owner);
    const replacement = await repo.createHold({ siteId: 's', originalReserve: 30, targetReserve: 80, parkedSoc: 70, baselineLoadW: 500, safetyExpiresAt: new Date() });
    const client = { setBackupReserve: vi.fn() };
    const result = await restoreBattery({ repo, siteId: 's', client: client as unknown as RestoreDeps['client'], reason: 'safety_timeout', expectedHoldId: id, leaseOwner: owner });
    expect(result.status).toBe('no_active_hold'); expect(client.setBackupReserve).not.toHaveBeenCalled();
    expect((await repo.getActiveHold('s'))?.id).toBe(replacement.id);
  });
  it('persists uncertainty across release/reclaim and guards the retry interval', async () => {
    const owner = randomUUID(); await repo.claimHold(id, owner); await repo.recordRestoreAttempt(id, owner, 'manual'); await repo.releaseHold(id, owner);
    expect((await repo.getActiveHold('s'))?.restore_attempted_at).toBeInstanceOf(Date);
    const next = randomUUID(); await repo.claimHold(id, next);
    expect(await repo.recordRestoreAttempt(id, next, 'manual')).toBe(false);
    await local.database.query(`UPDATE "BatteryHold" SET restore_attempted_at=now()-interval '16 minutes' WHERE id=$1`, [id]);
    expect(await repo.recordRestoreAttempt(id, next, 'manual')).toBe(true);
  });
  it('the scheduler migration retains cadence and sets the explicit pg_net budget', async () => {
    // Capture the cron SQL locally without installing pg_cron or calling HTTP.
    await local.database.query(`CREATE SCHEMA IF NOT EXISTS cron; CREATE TABLE IF NOT EXISTS cron.captured(name text PRIMARY KEY, schedule text, command text);
      CREATE OR REPLACE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$
        INSERT INTO cron.captured VALUES ($1,$2,$3) ON CONFLICT(name) DO UPDATE SET schedule=$2,command=$3 RETURNING 1::bigint $$;`);
    await local.database.query(await readFile('db-migrations/20261014133707_battery_hold_cron_timeout.sql', 'utf8'));
    const row = (await local.database.query('SELECT * FROM cron.captured')).rows[0];
    expect(row.schedule).toBe('*/15 * * * *'); expect(row.command).toContain('timeout_milliseconds := 65000');
  });
});
