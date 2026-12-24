import { Client } from 'pg';
import { resolveDatabaseConnection } from '../src/lib/db-ssl';
import { pathToFileURL } from 'node:url';

const targets = {
    dev: 'https://pwusagebeta.fm.rodeo/api/cron/restore-reserve',
    production: 'https://pwusage.fm.rodeo/api/cron/restore-reserve',
};

// Privileged, manual provisioning only. Never load application configuration or accept argv values.
export async function provisionCron(client: Pick<Client, 'query'>, target: keyof typeof targets, value: string) {
    if (!value || /\s/.test(value)) throw new Error('Invalid cron credential.');
    await client.query('BEGIN');
    try {
        const marker = await client.query("SELECT to_regclass('pwusage_env.environment') IS NOT NULL AS present");
        if (target === 'dev') {
            const dev = await client.query("SELECT 1 FROM pwusage_env.environment WHERE name = 'dev'");
            if (dev.rowCount !== 1) throw new Error('Wrong database.');
        } else if (marker.rows[0]?.present !== false) {
            throw new Error('Wrong database.');
        }

        // Check the configured destination in SQL without returning decrypted values.
        const destination = await client.query(
            "SELECT 1 FROM vault.decrypted_secrets WHERE name = 'battery_restore_cron_target_url' AND decrypted_secret = $1",
            [targets[target]],
        );
        if (destination.rowCount !== 1) throw new Error('Wrong cron destination.');
        // Supabase grants SELECT on vault.secrets and writes through Vault functions.
        // Serialize both creation and rotation without requiring table UPDATE privileges.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('pwusage:vault:cron_secret', 0))");
        const existing = await client.query("SELECT id FROM vault.secrets WHERE name = 'cron_secret'");
        if (existing.rowCount === 0) {
            await client.query("SELECT vault.create_secret($1, 'cron_secret')", [value]);
        } else if (existing.rowCount === 1) {
            await client.query('SELECT vault.update_secret($1, $2)', [existing.rows[0].id, value]);
        } else {
            throw new Error('Ambiguous cron configuration.');
        }
        await client.query('COMMIT');
    } catch {
        await client.query('ROLLBACK');
        throw new Error('Cron provisioning refused or failed.');
    }
}

async function run() {
    const target = process.env.CRON_TARGET;
    const connectionString = process.env.CRON_DATABASE_URL;
    const value = process.env.CRON_VALUE;
    if (process.argv.length !== 2 || !connectionString || !value || (target !== 'dev' && target !== 'production')) {
        throw new Error('Missing explicit cron provisioning inputs.');
    }
    const client = new Client({ ...resolveDatabaseConnection(connectionString, {}), connectionTimeoutMillis: 10000 });
    try {
        await client.connect();
        await provisionCron(client, target, value);
    } finally {
        await client.end();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    run().catch(() => {
        console.error('Cron provisioning failed. Check the selected database, marker and cron destination.');
        process.exitCode = 1;
    });
}
