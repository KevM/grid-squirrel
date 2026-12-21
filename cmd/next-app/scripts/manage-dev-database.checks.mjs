// Run only via the private socket created by test-dev-migrations.sh.
import pg from 'pg';
import { inventory, maintain, options } from './manage-dev-database.mjs';

function check(value) {
    if (!value) throw new Error('check failed');
}

async function refuses(run, reason) {
    try { await run(); } catch (error) {
        check(error.message.includes(reason));
        return;
    }
    throw new Error('unexpected success');
}

let stage = 'arguments';
async function exercise() {
    for (const args of [['production'], ['local', 'reset'], ['preview', 'reset', '--erase-local'], ['preview', 'apply', 'extra']]) {
        await refuses(() => options(args), 'Use local');
    }
    const host = process.argv[2];
    check(/^\/tmp\/gs-migrations\.[a-zA-Z0-9]{8}$/.test(host));
    const db = new pg.Client({ host, user: 'postgres', database: 'postgres', port: 5432 });
    await db.connect();
    try {
        stage = 'fixture';
        await db.query(`
            CREATE SCHEMA supabase_migrations;
            CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, name text, statements text[]);
            ALTER TABLE cron.job ADD COLUMN active boolean DEFAULT true;
            CREATE FUNCTION cron.alter_job(id bigint, active boolean) RETURNS void LANGUAGE sql AS $$
                UPDATE cron.job SET active=$2 WHERE jobid=$1
            $$;
            INSERT INTO public."User"(id) VALUES ('fixture');
        `);
        const files = inventory();
        const old = [...files.keys()].filter(v => v < '20261220183006' || v === '20261220185801');
        await db.query('INSERT INTO supabase_migrations.schema_migrations(version) SELECT unnest($1::text[])', [old]);
        const preview = ['preview', 'apply'];
        const reset = ['local', 'reset', '--erase-local'];
        const users = async () => (await db.query('SELECT 1 FROM public."User"')).rowCount;
        stage = 'target checks';
        await refuses(() => maintain(db, preview), 'Wrong target');
        await db.query('DROP TABLE pwusage_env.copy_scope');
        await refuses(() => maintain(db, reset), 'Wrong target');
        const pending = await maintain(db, ['preview']);
        check(pending.length === files.size - old.length && pending.includes('20261220183006'));
        stage = 'migration rollback';
        const broken = new Map(files);
        broken.set('20990101000000', { name: 'missing', path: 'missing-file.sql' });
        await refuses(() => maintain(db, preview, broken), 'ENOENT');
        check((await maintain(db, ['preview'])).length === pending.length);
        stage = 'blocked reset rolls back upgrade';
        await db.query(`INSERT INTO public."BatteryHoldStartClaim" VALUES ('fixture', gen_random_uuid(), now()+interval '1 hour')`);
        await refuses(() => maintain(db, ['preview', 'reset', '--erase-preview']), 'Resolve reserve');
        check((await maintain(db, ['preview'])).length === pending.length && await users() === 1);
        await db.query('DELETE FROM public."BatteryHoldStartClaim"');
        stage = 'upgrade';
        check((await maintain(db, preview)).length === pending.length);
        check((await maintain(db, preview)).length === 0 && await users() === 1);
        check((await db.query("SELECT 1 FROM cron.job WHERE jobname IN ('calendar-retention-trigger','support-audit-purge-trigger') AND NOT active")).rowCount === 2);
        stage = 'reset guard';
        await db.query(`UPDATE pwusage_env.environment SET name='local';
            INSERT INTO public."BatteryHoldStartClaim" VALUES ('fixture', gen_random_uuid(), now()+interval '1 hour')`);
        await refuses(() => maintain(db, reset), 'Resolve reserve');
        check(await users() === 1);
        await db.query('DELETE FROM public."BatteryHoldStartClaim"');
        stage = 'reset';
        await maintain(db, reset);
        check(await users() === 0 && (await maintain(db, ['local'])).length === 0);
        check((await db.query('SELECT 1 FROM public."BatterySaverControl"')).rowCount === 1);
        console.log('Dev maintenance checks passed, migrations applied:', pending.length);
    } finally {
        await db.end();
    }
}

exercise().catch(error => {
    console.error('Maintenance check failed at', stage, /^[A-Z0-9]{5}$/.test(error.code) ? error.code : '');
    process.exitCode = 1;
});
