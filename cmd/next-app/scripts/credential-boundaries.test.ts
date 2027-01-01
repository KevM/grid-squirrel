import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createActivityTestDatabase, ensureRoles, safeActivityTestSocket } from '../src/features/battery-saver/server/battery-hold-activity-test-db';
import { provisionCron } from './set-vault-secret';

describe('cron provisioning boundaries', () => {
    it.each(['ci.yml', 'production.yml'])('keeps cron provisioning out of %s', workflow => {
        const ci = readFileSync(`../../.github/workflows/${workflow}`, 'utf8');
        expect(ci.includes('CRON_SECRET')).toBe(false);
    });

    it('keeps cron provisioning manual and separate from migrations', () => {
        const manual = readFileSync('../../.github/workflows/provision-cron.yml', 'utf8');
        const bootstrap = readFileSync('db-migrations/20260525030000_supabase_cron_trigger.sql', 'utf8');
        expect(bootstrap.includes('{{CRON_SECRET}}')).toBe(false);
        expect(manual.includes('workflow_dispatch:')).toBe(true);
        expect(manual.includes("github.ref == 'refs/heads/main'")).toBe(true);
        const [dev, prod] = manual.split('- name: Provision Production only');
        expect(dev.includes('secrets.DEV_CRON_SECRET') && !dev.includes('secrets.PROD_CRON_SECRET')).toBe(true);
        expect(prod.includes('secrets.PROD_CRON_SECRET') && !prod.includes('secrets.DEV_CRON_SECRET')).toBe(true);
    });


    it.skipIf(!safeActivityTestSocket)('provisions only the marked database and matching destination', async () => {
        const pool = await createActivityTestDatabase('cron_provisioning');
        await ensureRoles(pool, ['cron_provisioner']);
        const client = await pool.connect();
        try {
            await client.query(`
                CREATE SCHEMA vault;
                CREATE TABLE vault.secrets (id serial PRIMARY KEY, name text UNIQUE, value text);
                CREATE VIEW vault.decrypted_secrets AS SELECT name, value AS decrypted_secret FROM vault.secrets;
                CREATE FUNCTION vault.create_secret(text, text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
                    INSERT INTO vault.secrets (name, value) VALUES ($2, $1) $$;
                CREATE FUNCTION vault.update_secret(integer, text) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
                    UPDATE vault.secrets SET value = $2 WHERE id = $1 $$;
                INSERT INTO vault.secrets (name, value) VALUES
                  ('battery_restore_cron_target_url', 'https://pwusagebeta.fm.rodeo/api/cron/restore-reserve');
            `);
            const refused = (target: 'dev' | 'production') =>
                provisionCron(client, target, 'wrong').then(() => false, () => true);
            expect(await refused('dev')).toBe(true);
            expect(await refused('production')).toBe(true);
            await client.query(`CREATE SCHEMA pwusage_env;
                CREATE TABLE pwusage_env.environment (name text);
                INSERT INTO pwusage_env.environment VALUES ('dev');
                GRANT USAGE ON SCHEMA vault, pwusage_env TO cron_provisioner;
                GRANT SELECT ON vault.secrets, vault.decrypted_secrets, pwusage_env.environment TO cron_provisioner;
                SET ROLE cron_provisioner`);
            await provisionCron(client, 'dev', 'synthetic-first');
            await provisionCron(client, 'dev', "synthetic-'second");
            const matches = async (value: string) => (await client.query(
                "SELECT 1 FROM vault.secrets WHERE name = 'cron_secret' AND value = $1", [value],
            )).rowCount === 1;
            expect(await matches("synthetic-'second")).toBe(true);
            await client.query('RESET ROLE');
            await client.query(`UPDATE vault.secrets SET value = 'https://pwusage.fm.rodeo/api/cron/restore-reserve'
                WHERE name = 'battery_restore_cron_target_url'`);
            expect(await refused('production')).toBe(true);
            expect(await refused('dev')).toBe(true);
            expect(await matches("synthetic-'second")).toBe(true);
            await client.query('DROP TABLE pwusage_env.environment; SET ROLE cron_provisioner');
            await provisionCron(client, 'production', 'synthetic-final');
            expect(await matches('synthetic-final')).toBe(true);
        } finally {
            client.release();
            await pool.end();
        }
    });
});
