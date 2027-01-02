import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activityTestSocket, ensureRoles, safeActivityTestSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { controls, type Control } from './emergency-control-types';
import { changeControl, isPaused, readControls } from './emergency-controls';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { parkBattery, restoreBattery, type ParkDeps } from '@/features/battery-saver/server/battery-hold-service';
import { verifyBatteryReserves } from '@/features/battery-saver/server/battery-reserve-verification';
import { TeslaAuthError } from './tesla-fleet-errors';
import { GET } from '../app/api/health/route';

const local = vi.hoisted(() => ({
  db: undefined as unknown as PoolClient, event: vi.fn(), client: vi.fn(),
}));
vi.mock('./db', () => ({ pool: { query: (...args: unknown[]) => Reflect.apply(local.db.query, local.db, args) } }));
vi.mock('./observability', () => ({
  logEvent: local.event, observeRoute: (_path: string, handler: unknown) => handler,
}));
vi.mock('./auth-checks', () => ({ isUserAdmin: async () => false }));
vi.mock('@/features/battery-saver/server/battery-hold-activity-repo', () => ({ reconcileBatteryHoldActivities: vi.fn() }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => false }));
vi.mock('./tesla-client-factory', () => ({ createTeslaClientForSite: local.client }));
vi.mock('./tesla-fleet-errors', () => {
  class TeslaAuthError extends Error {
    constructor(message: string, readonly status: number) { super(message); }
  }
  return { TeslaAuthError, isTeslaAuthError: (error: unknown) => error instanceof TeslaAuthError };
});

const switches = ['starts_paused', 'tariff_paused', 'registration_paused', 'ai_paused',
  'billing_paused', 'trmnl_paused', 'calendars_paused'] as const;
const migrations = [
  '20260525000000_add_battery_hold', '20260525010000_battery_hold_enhancements',
  '20260525020000_add_cancelled_observed_reserve', '20261002135116_battery_hold_monitoring',
  '20261014133344_battery_hold_monitor_claim', '20261218144822_battery_saver_start_control',
  '20261218181607_battery_reserve_verification', '20261218184759_emergency_controls',
];
const repo = new BatteryHoldRepo();
const sql = (statement: string) => local.db.query(statement);
const pause = (key: Control, paused: boolean, revision: number) =>
  changeControl(key, paused, revision, 'drill');

function fixture() {
  const read = vi.fn(async () => ({ backup_reserve_percent: 20 }));
  const write = vi.fn<(site: string, reserve: number) => Promise<void>>().mockResolvedValue(undefined);
  const client = {
    getEnergySiteInfo: read, setBackupReserve: write,
    getLiveStatus: async () => ({ percentage_charged: 99, load_power: 500 }),
  };
  local.client.mockResolvedValue(client);
  const deps: ParkDeps = { siteId: 'home', repo, client: client as unknown as ParkDeps['client'] };
  return {
    read, write, start: () => parkBattery(deps),
    stop: (reason: 'manual' | 'timer_elapsed') => restoreBattery({ ...deps, reason }),
  };
}

let publicStatus: number | undefined;
async function sample() {
  local.event.mockClear();
  const response = await GET(new Request('https://drill.invalid/api/health'));
  publicStatus ??= response.status;
  expect(response.status).toBe(publicStatus);
  const calls = local.event.mock.calls.filter(([, name]) => name.startsWith('battery-hold.watchdog.'));
  expect(calls.length).toBe(1);
  return calls[0][1] as string;
}

// One fresh database per run. One connection keeps each synthetic scenario in its own transaction.
describe.skipIf(!safeActivityTestSocket)('emergency rehearsal', () => {
  let pool: Pool;
  beforeAll(async () => {
    if (!safeActivityTestSocket) throw new Error('Disposable test socket required');
    const config = { host: activityTestSocket, port: 55440, user: process.env.USER, max: 1 };
    const database = 'rehearsal_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ ...config, database: 'postgres' });
    try { await admin.query('CREATE DATABASE ' + database); }
    finally { await admin.end(); }
    pool = new Pool({ ...config, database });
    await ensureRoles(pool, ['anon', 'authenticated', 'service_role']);
    local.db = await pool.connect();
    await sql(`
      CREATE TABLE "User" (id text PRIMARY KEY);
      CREATE TABLE "Site" (id text PRIMARY KEY, tesla_hardware_id text);
      CREATE TABLE "SiteMember" (site_id text, user_id text, access_suspended_at timestamptz);
      CREATE TABLE "EnergyDayArchive" (status text);
      CREATE TABLE "BatteryHoldStartClaim" (claim_key text PRIMARY KEY, owner uuid, expires_at timestamptz);
      INSERT INTO "Site" VALUES ('home', 'unit');
      INSERT INTO "User" VALUES ('returning');
    `);
    for (const name of migrations) await sql(await readFile('db-migrations/' + name + '.sql', 'utf8'));
    await sql('ALTER TABLE "BatteryHold" ADD COLUMN started_by_user_id text');
  });
  afterAll(async () => { local.db?.release(); await pool?.end(); });
  beforeEach(async () => {
    vi.clearAllMocks();
    publicStatus = undefined;
    await sql('BEGIN');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await sql('ROLLBACK');
  });

  it.each(switches)('%s isolates pause, stale edit, legacy read and resume', async key => {
    expect(Object.keys(controls).length).toBe(switches.length);
    expect(await isPaused(key)).toBe(false);
    expect(await pause(key, true, 0)).toBe(true);
    expect(await pause(key, false, 0)).toBe(false);
    for (const other of switches) expect(await isPaused(other)).toBe(other === key);
    // Replay the old singleton seed without committing the scenario transaction.
    await sql(`INSERT INTO "BatterySaverControl" (starts_paused) VALUES (false)
      ON CONFLICT (singleton) DO NOTHING`);
    const paused = await readControls();
    expect(paused.state[key]).toBe(true);
    expect(paused.state.revision).toBe(1);
    expect(paused.history.length).toBe(1);
    expect(paused.history[0].control).toBe(key);
    expect(paused.history[0].actor).toBe('drill');
    expect(paused.history[0].paused).toBe(true);
    expect(await repo.startsAllowed()).toBe(key !== 'starts_paused');
    expect(await pause(key, false, 1)).toBe(true);
    for (const other of switches) expect(await isPaused(other)).toBe(false);
    const resumed = await readControls();
    expect(resumed.state.revision).toBe(2);
    expect(resumed.history.length).toBe(2);
    expect(resumed.history[0].control).toBe(key);
    expect(resumed.history[0].paused).toBe(false);
  });

  it('fails closed across all seven guards when the table is unavailable', async () => {
    await sql('SAVEPOINT missing');
    await sql('ALTER TABLE "BatterySaverControl" RENAME TO "OfflineControl"');
    for (const key of switches) {
      await sql('SAVEPOINT failed_read');
      expect(await isPaused(key)).toBe(true);
      expect(local.event.mock.lastCall?.[1]).toBe('emergency.read-failed');
      await sql('ROLLBACK TO failed_read');
    }
    await sql('ROLLBACK TO missing');
    for (const key of switches) expect(await isPaused(key)).toBe(false);
  });

  it('keeps other pauses across legacy SQL and permits returning users only', async () => {
    await pause('registration_paused', true, 0);
    await sql('UPDATE "BatterySaverControl" SET starts_paused = true');
    expect(await pause('registration_paused', false, 1)).toBe(false);
    await sql('UPDATE "BatterySaverControl" SET starts_paused = false');
    expect(await isPaused('registration_paused')).toBe(true);
    await sql(`INSERT INTO "User" VALUES ('returning') ON CONFLICT (id) DO UPDATE SET id = excluded.id`);
    await sql('SAVEPOINT registration');
    const code = await sql(`INSERT INTO "User" VALUES ('new')`).then(() => '', error => error.code);
    expect(code).toBe('GS001');
    await sql('ROLLBACK TO registration');
    expect(await pause('registration_paused', false, 3)).toBe(true);
    await sql(`INSERT INTO "User" VALUES ('new')`);
  });

  it('rechecks a pause after telemetry, tracks an already dispatched start and permits manual stop', async () => {
    const f = fixture();
    f.read.mockImplementationOnce(async () => {
      await pause('starts_paused', true, 0);
      return { backup_reserve_percent: 20 };
    });
    expect((await f.start()).status).toBe('starts_paused');
    expect(f.write).toHaveBeenCalledTimes(0);
    await pause('starts_paused', false, 1);
    f.write.mockImplementationOnce(async () => { await pause('starts_paused', true, 2); });
    expect((await f.start()).status).toBe('ok');
    expect((await f.start()).status).toBe('starts_paused');
    expect((await f.stop('manual')).status).toBe('ok');
    expect(f.write.mock.calls.map(([, reserve]) => reserve).join(',')).toBe('100,20');
  });

  it('warns immediately for an uncertain start with no durable hold to restore', async () => {
    const f = fixture();
    f.write.mockRejectedValueOnce(new Error('timeout'));
    expect((await f.start()).status).toBe('error');
    expect(local.event.mock.lastCall?.[1]).toBe('battery-hold.reserve-unconfirmed');
    expect(local.event.mock.lastCall?.[2].result).toBe('uncertain');
    expect((await f.stop('manual')).status).toBe('no_active_hold');
    await verifyBatteryReserves();
    expect(f.write).toHaveBeenCalledTimes(1);
    expect(await sample()).toBe('battery-hold.watchdog.ok');
  });

  it('detects missed runs, survives lost access and reconciles a lost acknowledgement while paused', async () => {
    const f = fixture();
    expect(await sample()).toBe('battery-hold.watchdog.ok');
    expect((await f.start()).status).toBe('ok');
    await pause('starts_paused', true, 0);
    await sql(`UPDATE "BatteryHold" SET monitoring = NULL, created_at = now() - interval '20 minutes',
      safety_expires_at = now() - interval '11 minutes'`);
    expect(await sample()).toBe('battery-hold.watchdog.overdue');
    expect((await repo.restoreHealth()).stale).toBe(1);
    expect((await repo.restoreHealth()).expired).toBe(1);
    f.read.mockResolvedValue({ backup_reserve_percent: 100 });
    f.write.mockRejectedValueOnce(new TeslaAuthError('denied', 403))
      .mockRejectedValueOnce(new Error('lost acknowledgement'));
    expect((await f.stop('timer_elapsed')).status).toBe('needs_reauth');
    expect((await repo.getActiveHold('home'))?.restore_attempted_at).toBeNull();
    expect((await f.stop('timer_elapsed')).status).toBe('error');
    await sql(`UPDATE "BatteryHold" SET restore_attempted_at = now() - interval '11 minutes'
      WHERE restore_attempted_at IS NOT NULL`);
    expect((await repo.restoreHealth()).uncertain).toBe(1);
    expect((await f.stop('manual')).status).toBe('error');
    f.read.mockResolvedValue({ backup_reserve_percent: 20 });
    expect((await f.stop('timer_elapsed')).status).toBe('ok');
    expect(f.write).toHaveBeenCalledTimes(3);
    expect(await sample()).toBe('battery-hold.watchdog.ok');
    await sql(`UPDATE "BatteryHold" SET verify_due_at = now() - interval '11 minutes'
      WHERE verify_due_at IS NOT NULL`);
    expect(await sample()).toBe('battery-hold.watchdog.overdue');
    await verifyBatteryReserves();
    expect(local.event.mock.lastCall?.[1]).toBe('battery-hold.reserve-confirmed');
    expect(await sample()).toBe('battery-hold.watchdog.ok');
    expect(f.write).toHaveBeenCalledTimes(3);
  });

  it('honors a later owner override after an uncertain stop, even past the retry window', async () => {
    const f = fixture();
    expect((await f.start()).status).toBe('ok');
    f.write.mockRejectedValueOnce(new Error('timeout'));
    expect((await f.stop('manual')).status).toBe('error');
    await sql(`UPDATE "BatteryHold" SET restore_attempted_at = now() - interval '16 minutes'
      WHERE restore_attempted_at IS NOT NULL`);
    f.read.mockResolvedValue({ backup_reserve_percent: 45 });
    expect((await f.stop('manual')).status).toBe('reserve_changed');
    expect((await f.stop('timer_elapsed')).status).toBe('no_active_hold');
    expect(f.write).toHaveBeenCalledTimes(2);
    expect(await sample()).toBe('battery-hold.watchdog.ok');
  });

  it('preserves legacy restore readback and escalates repeated failures without undoing an override', async () => {
    const f = fixture();
    expect((await f.start()).status).toBe('ok');
    await pause('starts_paused', true, 0);
    await sql(`UPDATE "BatteryHold" SET verify_due_at = now()`);
    const [pending] = await repo.claimReserveChecks();
    await sql(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now()`);
    expect(await repo.finishReserveCheck(pending, 'confirmed')).toBe(false);
    f.read.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ backup_reserve_percent: 50 });
    for (const expected of ['retry', 'retry', 'unconfirmed']) {
      await sql(`UPDATE "BatteryHold" SET verify_due_at = now() WHERE verify_due_at IS NOT NULL`);
      local.event.mockClear();
      await verifyBatteryReserves();
      expect(local.event.mock.lastCall?.[1]).toBe('battery-hold.reserve-' + expected);
    }
    expect(local.event.mock.lastCall?.[2].result).toBe('mismatch');
    expect(local.event.mock.lastCall?.[2].operation).toBe('restore');
    await verifyBatteryReserves();
    expect(f.read).toHaveBeenCalledTimes(4);
    expect(f.write).toHaveBeenCalledTimes(1);
  });

  it('reports a failed checker and recovers even if its warning reaches the sink late', async () => {
    const healthy = await sample();
    vi.spyOn(BatteryHoldRepo.prototype, 'restoreHealth').mockRejectedValueOnce(new Error('offline'));
    const failed = await sample();
    const recovered = await sample();
    expect(failed).toBe('battery-hold.watchdog.failed');
    expect(recovered).toBe('battery-hold.watchdog.ok');

    // Synthetic sink, in minutes. Sample time determines freshness, arrival determines visibility.
    const samples = [
      { at: 0, received: 0, event: healthy },
      { at: 20, received: 27, event: failed },
      { at: 25, received: 26, event: recovered },
      { at: 30, received: 34, event: failed },
      { at: 35, received: 36, event: recovered },
    ];
    const transitions: number[] = [];
    let open = false;
    for (const minute of [0, 10, 16, 25, 26, 27, 30, 34, 36]) {
      const latest = samples.filter(s => s.received <= minute && s.at > minute - 15).at(-1);
      const alert = latest?.event !== 'battery-hold.watchdog.ok';
      if (alert !== open) transitions.push(minute);
      open = alert;
    }
    expect(transitions.join(',')).toBe('16,26,34,36');
  });
});
