import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { activityTestSocket, createDeliveryTestDatabase, safeActivityTestSocket } from './battery-hold-activity-test-db';
import { controls, type Control } from './emergency-control-types';
import { changeControl, isPaused, readControls } from './emergency-controls';
import { BatteryHoldRepo } from './battery-hold-repo';
import { parkBattery, restoreBattery, type ParkDeps } from './battery-hold-service';
import { verifyBatteryReserves } from './battery-reserve-verification';
import { startGrant, readHistoryStatus } from './support-access/grants';

const local = vi.hoisted(() => ({ db: undefined as unknown as Pool, client: vi.fn(), send: vi.fn() }));
vi.mock('./db', () => ({ pool: { query: (...args: unknown[]) => Reflect.apply(local.db.query, local.db, args) } }));
vi.mock('./email/send-email', () => ({ sendEmail: local.send }));
vi.mock('./observability', () => ({ logEvent: vi.fn() }));
vi.mock('./battery-hold-activity-repo', () => ({ reconcileBatteryHoldActivities: vi.fn() }));
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => false }));
vi.mock('./tesla-client-factory', () => ({ createTeslaClientForSite: local.client }));

// Run once per process in order, against the same disposable cluster.
const phase = process.env.PILOT_ROLLBACK_PHASE;
const database = 'pilot_rollback';
const keys = Object.keys(controls) as Control[];
const sql = (statement: string) => local.db.query(statement);

async function seed() {
    await sql(`
        ALTER TABLE "User" ADD COLUMN email text, ADD COLUMN email_verified_at timestamptz;
        ALTER TABLE "SiteMember" ADD PRIMARY KEY (site_id, user_id);
        ALTER TABLE "Site" ADD COLUMN name text;
        CREATE TABLE "EnergyDayArchive" (site_id text, day_start date, status text);
        CREATE TABLE "BatteryHoldStartClaim" (claim_key text PRIMARY KEY, owner uuid, expires_at timestamptz);
        INSERT INTO "User" (id, roles) VALUES ('operator', ARRAY['admin']);
        INSERT INTO "User" (id, email, email_verified_at) VALUES ('member', 'member@example.invalid', now());
        INSERT INTO "Site" VALUES ('home', 'member', 'unit', 'House');
        INSERT INTO "SiteMember" VALUES ('home', 'member');
    `);
    for (const file of [
        '20261218144822_battery_saver_start_control', '20261218181607_battery_reserve_verification',
        '20261218184759_emergency_controls', '20261220154901_support_access_audit',
        '20261220154918_support_access_grants', '20261220183004_end_support_on_demotion',
        '20261220185801_end_support_on_customer_deactivation', '20261220224234_protect_battery_start_identity',
        '20261221002730_support_audit_retention', '20261221002731_reconcile_pilot_access',
    ]) await sql(await readFile(`db-migrations/${file}.sql`, 'utf8'));
}

it.skipIf(!phase)('carries held work and revoked consent across a rollback', async () => {
    if (!safeActivityTestSocket || !phase || !['seed', 'fallback', 'return'].includes(phase)) {
        throw new Error('Expected a disposable socket and a known rollback phase');
    }
    const db = local.db = phase === 'seed' ? await createDeliveryTestDatabase(database)
        : new Pool({ host: activityTestSocket, port: 55440, user: process.env.USER, database });
    try {
        const read = vi.fn(async () => ({ backup_reserve_percent: phase === 'fallback' ? 100 : 20 }));
        const write = vi.fn().mockResolvedValue(undefined);
        const client = { getEnergySiteInfo: read, setBackupReserve: write,
            getLiveStatus: async () => ({ percentage_charged: 99, load_power: 500 }) };
        local.client.mockResolvedValue(client);
        const deps: ParkDeps = { siteId: 'home', repo: new BatteryHoldRepo(), client: client as unknown as ParkDeps['client'] };
        expect(keys).toHaveLength(7);
        if (phase === 'seed') {
            await seed();
            local.send.mockResolvedValue({ status: 'sent' });
            expect(!!await startGrant('home', 'member', 'operator', 'History')).toBe(true);
            expect(local.send).toHaveBeenCalledTimes(1);
            expect((await parkBattery(deps)).status).toBe('ok');
            expect(write).toHaveBeenCalledTimes(1);
            await sql(`UPDATE "BatteryHold" SET monitoring=NULL, safety_expires_at=now()-interval '11 minutes';
                UPDATE "User" SET roles='{}' WHERE id='operator';
                UPDATE "User" SET roles=ARRAY['admin'] WHERE id='operator';
                UPDATE "SiteMember" SET access_suspended_at=now()`);
            await sql(`INSERT INTO "User" (id) VALUES ('former');
                INSERT INTO "SupportAccessAudit" (grant_id, customer_id, site_id, admin_id, reason, started_at)
                VALUES ('former-grant', 'former', 'home', 'operator', 'History', now());
                DELETE FROM "User" WHERE id='former'`);
            for (const [i, key] of keys.entries()) expect(await changeControl(key, true, i, 'drill')).toBe(true);
            return;
        }
        expect((await readControls()).state.revision).toBe(7);
        for (const key of keys) expect(await isPaused(key)).toBe(true);
        expect(await changeControl('starts_paused', false, 0, 'drill')).toBe(false);
        expect((await parkBattery(deps)).status).toBe('starts_paused');
        expect((await sql(`SELECT 1 FROM "SupportAccessAudit" WHERE deleted_at IS NOT NULL
            AND customer_id IS NULL AND site_id IS NULL AND reason IS NULL AND notified IS NULL
            AND grant_id <> 'former-grant'`)).rowCount).toBe(1);
        const revoked = await sql('SELECT id FROM "SupportAccessGrant" WHERE revoked_at IS NOT NULL');
        expect(revoked.rowCount).toBe(1);
        expect(await readHistoryStatus(revoked.rows[0].id, 'operator') === null).toBe(true);
        expect(await startGrant('home', 'member', 'operator', 'History') === null).toBe(true);
        expect(local.send).not.toHaveBeenCalled();
        if (phase === 'fallback') {
            expect((await sql('SELECT purge_support_audits() AS removed')).rows[0].removed).toBe('0');
            expect((await deps.repo.restoreHealth()).expired).toBe(1);
            expect((await restoreBattery({ ...deps, reason: 'timer_elapsed' })).status).toBe('ok');
            expect(write).toHaveBeenCalledTimes(1);
            expect(write.mock.calls[0][1]).toBe(20);
            expect((await sql(`UPDATE "BatteryHold" SET verify_due_at=now() WHERE status='restored'
                AND verify_due_at IS NOT NULL`)).rowCount).toBe(1);
            return;
        }
        await sql(`UPDATE "SupportAccessAudit" SET deleted_at=now()-interval '90 days' WHERE deleted_at IS NOT NULL`);
        expect((await sql('SELECT purge_support_audits() AS removed')).rows[0].removed).toBe('1');
        await verifyBatteryReserves();
        await verifyBatteryReserves();
        expect(read).toHaveBeenCalledTimes(1);
        expect(write).not.toHaveBeenCalled();
        expect((await sql(`SELECT 1 FROM "BatteryHold" WHERE verify_result='confirmed'
            AND verify_due_at IS NULL`)).rowCount).toBe(1);
        for (const [i, key] of keys.entries()) expect(await changeControl(key, false, 7 + i, 'drill')).toBe(true);
        expect((await readControls()).state.revision).toBe(14);
        expect(await deps.repo.startsAllowed()).toBe(true);
    } finally {
        await db.end();
    }
});
