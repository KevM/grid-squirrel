import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { query, connect, getSite } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn(), getSite: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query, connect } }));
const flags = vi.hoisted(() => ({ sharing: true }));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: () => flags.sharing }));
// Only the installation query is under test; the site lookup is stubbed.
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = getSite; } }));
import { TrmnlInstallationRepo } from '@/features/trmnl/server/trmnl-installation-repo';

// Run with npm run test:compact -- src/features/trmnl/server/trmnl-installation-repo.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const SCHEMA = 'trmnl_installation_repo_test';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('TrmnlInstallationRepo.findByUuidWithSite against PostgreSQL', () => {
    let pool: Pool;
    const repo = new TrmnlInstallationRepo();

    beforeAll(async () => {
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439, database: 'postgres',
            user: process.env.USER, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
        await pool.query(`CREATE TABLE IF NOT EXISTS "User" (id text PRIMARY KEY, is_active boolean DEFAULT true, email_verified_at timestamptz)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS "SiteMember" (site_id text, user_id text, tesla_energy_site_id text, access_suspended_at timestamptz)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS "Site" (id text PRIMARY KEY, user_id text, tesla_hardware_id text)`);
        await pool.query(`CREATE TABLE "ArchiveErasure" (site_id text, hardware_digest bytea, alias_digests bytea[], verified_at timestamptz)`);
        await pool.query(`CREATE TABLE IF NOT EXISTS "TrmnlInstallation" (
            id serial PRIMARY KEY,
            uuid text UNIQUE,
            site_id text NOT NULL,
            plugin_setting_id integer,
            json jsonb,
            access_token text,
            refresh_token text,
            access_token_fp text,
            installed_by_user_id text,
            created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
        getSite.mockImplementation(async (id: string) => ({ id }));
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "TrmnlInstallation", "Site", "User", "SiteMember"');
        await pool.query(`INSERT INTO "User" (id, email_verified_at) VALUES
            ('installer-verified', now()), ('installer-unverified', NULL), ('owner-verified', now()), ('owner-unverified', NULL)`);
        await pool.query(`INSERT INTO "SiteMember" (site_id, user_id) VALUES
            ('site-1', 'installer-verified'), ('site-1', 'installer-unverified'), ('site-2', 'installer-verified')`);
        await pool.query(`INSERT INTO "Site" (id, user_id) VALUES ('site-1', 'owner-verified'), ('site-2', 'owner-unverified'), ('site-3', 'gone')`);
    });

    const install = async (uuid: string, siteId: string, installedByUserId: string | null) => {
        await pool.query(`INSERT INTO "TrmnlInstallation" (uuid, site_id, installed_by_user_id) VALUES ($1, $2, $3)`,
            [uuid, siteId, installedByUserId]);
    };
    const verifiedFor = async (uuid: string) => (await repo.findByUuidWithSite(uuid))?.installerEmailVerified;

    it('keeps a suspended installer blocked across a sharing rollback', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        await pool.query(`UPDATE "Site" SET user_id='installer-verified' WHERE id='site-1';
            UPDATE "SiteMember" SET access_suspended_at=now() WHERE site_id='site-1'`);
        try {
            expect(await verifiedFor('dev-1')).toBeUndefined();
            flags.sharing = false;
            expect(await verifiedFor('dev-1')).toBeUndefined();
            await pool.query('UPDATE "SiteMember" SET access_suspended_at=NULL');
            expect(await verifiedFor('dev-1')).toBe(true);
        } finally {
            flags.sharing = true;
        }
    });

    it('temporarily hides a matched home without removing the installation', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        await pool.query(`INSERT INTO "ArchiveErasure" (site_id) VALUES ('site-1')`);
        try {
            expect(await verifiedFor('dev-1')).toBeUndefined();
        } finally {
            await pool.query('TRUNCATE "ArchiveErasure"');
        }
        expect(await verifiedFor('dev-1')).toBe(true);
    });

    it('reports true when the installing account has a confirmed email', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        expect(await verifiedFor('dev-1')).toBe(true);
    });

    it('reports false when the installing account has no confirmed email', async () => {
        await install('dev-1', 'site-1', 'installer-unverified');
        expect(await verifiedFor('dev-1')).toBe(false);
    });

    it('denies access when installed_by_user_id is null', async () => {
        await install('dev-owner-ok', 'site-1', null);
        await install('dev-owner-unverified', 'site-2', null);
        expect(await verifiedFor('dev-owner-ok')).toBeUndefined();
        expect(await verifiedFor('dev-owner-unverified')).toBeUndefined();
    });

    it('denies access after the installer loses membership', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        await pool.query(`DELETE FROM "SiteMember" WHERE site_id = 'site-1'`);
        expect(await verifiedFor('dev-1')).toBeUndefined();
    });

    it('denies access after the installer is deactivated', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        await pool.query(`UPDATE "User" SET is_active = false WHERE id = 'installer-verified'`);
        expect(await verifiedFor('dev-1')).toBeUndefined();
    });

    it('lets only the installing account decide, even when the owner is unverified', async () => {
        await install('dev-1', 'site-2', 'installer-verified');
        expect(await verifiedFor('dev-1')).toBe(true);
    });

    it('denies access for missing accounts', async () => {
        await install('dev-orphan-owner', 'site-3', null);
        await install('dev-orphan-installer', 'site-1', 'deleted-user');
        expect(await verifiedFor('dev-orphan-owner')).toBeUndefined();
        expect(await verifiedFor('dev-orphan-installer')).toBeUndefined();
    });

    it('returns no installation fields beyond the stored row, without tokens', async () => {
        await install('dev-1', 'site-1', 'installer-verified');
        const result = await repo.findByUuidWithSite('dev-1');
        expect(result?.installation).not.toHaveProperty('installer_found');
        expect(result?.installation).not.toHaveProperty('installer_email_verified');
        expect(result?.installation).not.toHaveProperty('access_token');
    });
});
