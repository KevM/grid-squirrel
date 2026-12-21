import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { createActivityTestDatabase, safeActivityTestSocket } from '../battery-hold-activity-test-db';
import { recordSupportAccess, supportHistory } from './audit';
import { listGrants, readHistoryStatus, reconcileGrantEnds, revokeGrant, startGrant } from './grants';

const local = vi.hoisted(() => ({ db: undefined as unknown as Pool, send: vi.fn(), shared: true, afterView: vi.fn() }));
vi.mock('../db', () => ({ pool: {
    query: async (...args: unknown[]) => {
        const result = await Reflect.apply(local.db.query, local.db, args);
        if (String(args[0]).includes('INSERT INTO "SupportAccessView"')) await local.afterView();
        return result;
    },
} }));
vi.mock('../email/send-email', () => ({ sendEmail: local.send }));
vi.mock('../site-membership-flag', () => ({ siteMembershipEnabled: () => local.shared }));
vi.mock('../observability', () => ({ logEvent: vi.fn() }));

it.skipIf(!safeActivityTestSocket)('audits grant retries, views, revocation and membership loss', async () => {
    const db = local.db = await createActivityTestDatabase('support_lifecycle');
    try {
        await db.query(`
            ALTER TABLE "User" ADD COLUMN email text, ADD COLUMN email_verified_at timestamptz;
            ALTER TABLE "Site" ADD COLUMN name text, ADD COLUMN tesla_hardware_id text;
            CREATE TABLE "ArchiveErasure" (site_id text, hardware_digest bytea, alias_digests bytea[], verified_at timestamptz);
            CREATE TABLE "SiteMember" (site_id text, user_id text, tesla_energy_site_id text, access_suspended_at timestamptz, PRIMARY KEY (site_id, user_id));
            CREATE TABLE "EnergyDayArchive" (site_id text, day_start date, status text);
            INSERT INTO "User" (id, roles) VALUES ('operator', ARRAY['admin']);
            INSERT INTO "User" (id, email, email_verified_at) VALUES ('member', 'member@example.invalid', now());
            INSERT INTO "Site" VALUES ('home', 'member', 'House');
            INSERT INTO "SiteMember" VALUES ('home', 'member');
        `);
        for (const file of ['20261220154901_support_access_audit', '20261220154918_support_access_grants']) {
            await db.query(await readFile(`db-migrations/${file}.sql`, 'utf8'));
        }
        local.send.mockResolvedValue({ status: 'sent' });
        const start = () => startGrant('home', 'member', 'operator', 'History');
        await db.query(`UPDATE "SiteMember" SET access_suspended_at=now()`);
        expect(await start() === null).toBe(true);
        await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL;
            INSERT INTO "ArchiveErasure" (site_id) VALUES ('home')`);
        expect(await start() === null).toBe(true);
        await db.query('TRUNCATE "ArchiveErasure"');
        const grant = await start();
        if (!grant) throw new Error('Expected active grant');
        for (const shared of [false, true]) {
            local.shared = shared;
            expect((await supportHistory('member')).length).toBe(1);
            await db.query(`UPDATE "SiteMember" SET access_suspended_at=now()`);
            expect((await supportHistory('member')).length).toBe(0);
            await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL;
                INSERT INTO "ArchiveErasure" (site_id) VALUES ('home')`);
            expect((await supportHistory('member')).length).toBe(0);
            await db.query('TRUNCATE "ArchiveErasure"');
        }
        await db.query(`INSERT INTO "ArchiveErasure" (site_id) VALUES ('home')`);
        expect(await readHistoryStatus(grant.grantId, 'operator') === null).toBe(true);
        await db.query('TRUNCATE "ArchiveErasure"');
        await db.query('UPDATE "SiteMember" SET access_suspended_at=now()');
        expect(await readHistoryStatus(grant.grantId, 'operator') === null).toBe(true);
        await db.query('UPDATE "SiteMember" SET access_suspended_at=NULL');
        expect(await readHistoryStatus(grant.grantId, 'operator') !== null).toBe(true);
        expect((await supportHistory('member'))[0].categories.includes('history_status')).toBe(true);
        await db.query(`INSERT INTO "User" (id) VALUES ('second'), ('outsider');
            INSERT INTO "SiteMember" VALUES ('home', 'second')`);
        expect(await startGrant('home', 'outsider', 'operator', 'History') === null).toBe(true);
        expect(await readHistoryStatus(grant.grantId, 'outsider') === null).toBe(true);
        const list = (actor: string) => listGrants('home', actor);
        const revoke = (actor: string) => revokeGrant('home', grant.grantId, actor);
        for (const shared of [false, true]) {
            local.shared = shared;
            expect((await list('member')).length).toBe(1);
            expect((await list('second')).length).toBe(shared ? 1 : 0);
            for (const actor of ['operator', 'outsider']) {
                expect((await list(actor)).length).toBe(0);
                expect(await revoke(actor)).toBe(false);
            }
            if (!shared) expect(await revoke('second')).toBe(false);
        }
        await db.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='second'`);
        expect(await revoke('second')).toBe(false);
        await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE user_id='second'`);
        // Revoke between the committed view audit and the archive read.
        local.afterView.mockImplementationOnce(() => revoke('second'));
        expect(await readHistoryStatus(grant.grantId, 'operator') === null).toBe(true);
        expect(await local.afterView.mock.results.at(-1)?.value).toBe(true);
        expect(await readHistoryStatus(grant.grantId, 'operator') === null).toBe(true);
        await db.query('UPDATE "SupportAccessGrant" SET end_recorded = false');
        await reconcileGrantEnds();
        expect((await db.query('SELECT 1 FROM "SupportAccessGrant" WHERE end_recorded')).rowCount).toBe(1);

        const pending = await db.query(`INSERT INTO "SupportAccessGrant" (site_id, customer_id, admin_id, reason)
            VALUES ('home', 'member', 'operator', 'History') RETURNING id, created_at`);
        const event = { action: 'started' as const, grantId: pending.rows[0].id, occurredAt: pending.rows[0].created_at,
            customerId: 'member', adminId: 'operator', siteId: 'home', reason: 'History', categories: [] };
        local.send.mockResolvedValueOnce({ status: 'failed' });
        expect(await recordSupportAccess(event).then(() => false, () => true)).toBe(true);
        await recordSupportAccess(event);
        expect((await supportHistory('member')).length).toBe(1);
        await db.query('DELETE FROM "SupportAccessGrant" WHERE NOT started');
        const history = await supportHistory('member');
        expect(history.length).toBe(2);
        expect(history.every(row => row.ended !== null)).toBe(true);

        local.send.mockImplementationOnce(async () => {
            await db.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='member'`);
            return { status: 'sent' };
        });
        expect(await start() === null).toBe(true);
        await db.query('UPDATE "SiteMember" SET access_suspended_at=NULL');
        const sharedGrant = await start();
        if (!sharedGrant) throw new Error('Expected shared grant');
        await db.query(`UPDATE "Site" SET user_id='second'`);
        local.shared = false;
        expect(await readHistoryStatus(sharedGrant.grantId, 'operator') === null).toBe(true);
        local.shared = true;
        expect(await readHistoryStatus(sharedGrant.grantId, 'operator') !== null).toBe(true);
        expect((await db.query('SELECT 1 FROM "SupportAccessAudit" WHERE ended_at IS NULL')).rowCount).toBe(1);
        await db.query(`DELETE FROM "SiteMember" WHERE user_id='member'`);
        expect(await readHistoryStatus(sharedGrant.grantId, 'operator') === null).toBe(true);
        expect((await list('second')).length).toBe(0);
        expect((await db.query('SELECT 1 FROM "SupportAccessAudit" WHERE ended_at IS NULL')).rowCount).toBe(0);
    } finally {
        await db.end();
    }
});
