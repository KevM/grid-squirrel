// Run only via the private socket created by test-dev-migrations.sh.
import pg from 'pg';
import { validateEndpoint, inventory, maintain, options } from './manage-dev-database.mjs';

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
    for (const args of [['production'], ['local', 'deploy'], ['local', 'reset'], ['preview', 'reset', '--erase-local'], ['preview', 'apply', 'extra']]) {
        await refuses(() => options(args), 'Use local');
    }
    for (const [target, host] of [['local', 'db.example.supabase.co'], ['preview', 'localhost'],
        ['preview', 'db.example.supabase.co:6543'], ['local', 'localhost:5432?host=elsewhere']]) {
        await refuses(() => validateEndpoint(target, new URL('postgres://' + host + '/test')), 'endpoint');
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
            INSERT INTO cron.job(jobname) VALUES ('untouched');
            -- Exercise scheduling inside a subtransaction with its own xmin.
            CREATE OR REPLACE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE plpgsql AS $$
            DECLARE scheduled bigint;
            BEGIN
                INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3)
                ON CONFLICT(jobname) DO UPDATE SET schedule=$2,command=$3 RETURNING jobid INTO scheduled;
                RETURN scheduled;
            EXCEPTION WHEN OTHERS THEN RAISE;
            END $$;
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
        const { versions: pending } = await maintain(db, ['preview']);
        check(pending.length === files.size - old.length && pending.includes('20261220183006'));
        stage = 'migration rollback';
        const broken = new Map(files);
        broken.set('20990101000000', { name: 'missing', path: 'missing-file.sql' });
        await refuses(() => maintain(db, preview, broken), 'ENOENT');
        check((await maintain(db, ['preview'])).versions.length === pending.length);
        stage = 'blocked reset rolls back upgrade';
        await db.query(`INSERT INTO public."BatteryHoldStartClaim" VALUES ('fixture', gen_random_uuid(), now()+interval '1 hour')`);
        await refuses(() => maintain(db, ['preview', 'reset', '--erase-preview']), 'Resolve reserve');
        check((await maintain(db, ['preview'])).versions.length === pending.length && await users() === 1);
        await db.query('DELETE FROM public."BatteryHoldStartClaim"');
        stage = 'automated Preview refuses changes to live schedules';
        const deploy = ['preview', 'deploy'];
        await refuses(() => maintain(db, deploy), 'schedule review');
        check((await maintain(db, ['preview'])).versions.length === pending.length);
        stage = 'upgrade';
        const result = await maintain(db, preview);
        check(result.versions.length === pending.length);
        check(result.paused.includes('calendar-retention-trigger'));
        check((await db.query("SELECT 1 FROM cron.job WHERE jobname='untouched' AND active")).rowCount === 1);
        check((await maintain(db, preview)).versions.length === 0 && await users() === 1);
        check((await db.query("SELECT 1 FROM cron.job WHERE jobname='calendar-retention-trigger' AND NOT active")).rowCount === 1);
        stage = 'Preview restore continuity';
        const reschedule = new Map(files);
        reschedule.set('20990101000000', files.get('20261218181626'));
        await db.query(`CREATE FUNCTION cron.disable_restore() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN NEW.active := false; RETURN NEW; END $$;
            CREATE TRIGGER simulate_disable BEFORE UPDATE ON cron.job
            FOR EACH ROW EXECUTE FUNCTION cron.disable_restore()`);
        await refuses(() => maintain(db, preview, reschedule), 'Migration would stop');
        await db.query('DROP TRIGGER simulate_disable ON cron.job');
        await refuses(() => maintain(db, deploy, reschedule), 'schedule review');
        const updated = await maintain(db, preview, reschedule);
        check(updated.restoreRescheduled);
        check((await db.query("SELECT 1 FROM cron.job WHERE jobname='restore-reserve-trigger' AND active")).rowCount === 1);
        await db.query("DELETE FROM supabase_migrations.schema_migrations WHERE version='20990101000000'");
        stage = 'automated Preview applies only pending SQL and preserves data';
        const last = '20990101000001';
        const ordinary = new Map(files);
        ordinary.set(last, files.get('20261230173121'));
        check((await maintain(db, deploy, ordinary)).versions.join() === last);
        check((await maintain(db, deploy, ordinary)).versions.length === 0 && await users() === 1);
        await db.query('DELETE FROM supabase_migrations.schema_migrations WHERE version=$1', [last]);
        stage = 'Preview archive references';
        await db.query(`INSERT INTO public."Site"(id, name, installed, timezone) VALUES ('archive', 'Fixture', now(), 'UTC');
            INSERT INTO public."SiteDayYearFile"(site_id, year, bucket, object_key, sha256, bytes, day_count, source_digest)
            VALUES ('archive', 2026, 'fixture', 'sample', repeat('0',64), 1, 1, 'fixture')`);
        await refuses(() => maintain(db, ['preview', 'reset', '--erase-preview']), 'Resolve reserve');
        check((await db.query('SELECT 1 FROM public."SiteDayYearFile"')).rowCount === 1);
        await db.query(`DELETE FROM public."Site" WHERE id='archive'`);
        stage = 'reset guard';
        await db.query(`UPDATE pwusage_env.environment SET name='local';
            INSERT INTO public."BatteryHoldStartClaim" VALUES ('fixture', gen_random_uuid(), now()+interval '1 hour')`);
        await refuses(() => maintain(db, reset), 'Resolve reserve');
        check(await users() === 1);
        await db.query('DELETE FROM public."BatteryHoldStartClaim"');
        stage = 'Battery Saver cancellation';
        await db.query(`INSERT INTO public."Site"(id, name, installed, timezone) VALUES ('home', 'Fixture', now(), 'UTC');
            INSERT INTO public."BatteryHold"(site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at)
            VALUES ('home', 10, 80, 80, 100, now())`);
        await db.query(`INSERT INTO public."LegacyCutoff" DEFAULT VALUES;
            INSERT INTO public."LegacyCutoffAccount"(account_id, credential_generation) VALUES ('fixture', 0);
            INSERT INTO public."LegacyCutoffSystem"(energy_system_id, account_id, utility_service_id)
                SELECT id, 'fixture', utility_service_id FROM public."Site" WHERE id='home'`);
        const cutoffCounts = async () => (await db.query(`
            SELECT 1 FROM public."LegacyCutoff"
            UNION ALL SELECT 1 FROM public."LegacyCutoffAccount"
            UNION ALL SELECT 1 FROM public."LegacyCutoffSystem"`)).rowCount;
        const blocked = () => refuses(() => maintain(db, reset), 'Resolve reserve');
        await db.query('UPDATE public."BatteryHold" SET verify_due_at=NULL');
        await blocked();
        await db.query(`UPDATE public."BatteryHold" SET status='cancelled', restore_reason='reserve_changed',
            restored_at=now(), cancelled_observed_reserve=50`);
        await blocked();
        await db.query('UPDATE public."BatteryHold" SET acknowledged_at=now(), verify_due_at=now()');
        await blocked();
        await db.query('UPDATE public."BatteryHold" SET verify_due_at=NULL, restore_reason=NULL');
        await blocked();
        await db.query(`UPDATE public."BatteryHold" SET restore_reason='reserve_changed'`);
        check(await cutoffCounts() === 3);
        stage = 'acknowledged cancellation reset';
        await maintain(db, reset);
        check(await cutoffCounts() === 0);
        check(await users() === 0 && (await maintain(db, ['local'])).versions.length === 0);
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
