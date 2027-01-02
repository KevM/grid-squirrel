import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { plan, parseVersions } from './production-migrations.mjs';
import { resolveDatabaseConnection } from '../src/lib/db-ssl.ts';

function requireSafe(ok, reason) {
    if (!ok) throw new Refusal(reason);
}
class Refusal extends Error {}

export function options(args) {
    const [target, mode = 'status', confirmation] = args;
    requireSafe(['local', 'preview'].includes(target) && (['status', 'apply', 'reset'].includes(mode)
        || (target === 'preview' && mode === 'deploy'))
        && (mode === 'reset' ? args.length === 3 && confirmation === '--erase-' + target : args.length <= 2),
    'Use local or preview, then status, apply, or reset --erase-<target>.');
    return { target, mode };
}

function connection(target, mode) {
    const local = target === 'local';
    const url = new URL(local ? process.env.LOCAL_DATABASE_URL : process.env.DEV_DATABASE_URL);
    // CI may share the runtime pooler URL. Use its session endpoint for maintenance.
    if (mode === 'deploy' && url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') url.port = '5432';
    validateEndpoint(target, url);
    requireSafe(url.username && url.password && url.pathname.length > 1, 'Expected explicit database and credentials.');
    return resolveDatabaseConnection(url.href, {});
}

export function validateEndpoint(target, url) {
    const local = target === 'local';
    requireSafe(['postgres:', 'postgresql:'].includes(url.protocol) && !url.search && !url.hash, 'Expected an explicit database endpoint without query overrides.');
    if (local) {
        requireSafe(['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) && url.port,
            'Local endpoint requires a loopback host and explicit port.');
    } else {
        requireSafe(/^db\.[a-z0-9]+\.supabase\.co$|^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)
            && (!url.port || url.port === '5432'), 'Preview requires a Supabase direct or session endpoint.');
    }
}

export function inventory() {
    const files = new Map();
    for (const dir of ['db-migrations', 'supabase/migrations']) {
        let names;
        try { names = readdirSync(dir); } catch (error) {
            if (dir === 'supabase/migrations' && error.code === 'ENOENT') continue;
            throw error;
        }
        for (const name of names.filter(n => n.endsWith('.sql'))) {
            const [version] = parseVersions([name]);
            requireSafe(!files.has(version), 'Duplicate migration version.');
            files.set(version, { name: name.slice(version.length + 1, -4), path: dir + '/' + name });
        }
    }
    return files;
}

// Review new tables explicitly. Never expand a reset via CASCADE or schema drops.
const keep = ['BatterySaverControl', 'EmergencyControlAudit', 'ArchiveHistorySchedule'];
const clear = `
ArchiveErasure ArchiveHealAttempt ArchiveObjectTombstone AuthRateLimit BatteryHold BatteryHoldActivity
BatteryHoldStartClaim DayAttribution EmailChallenge EnergyDayArchive EnergyDaySummary GrantRateLimit
LegacyCutoff LegacyCutoffAccount LegacyCutoffSystem
Home HomeInvitation HomeMembership HomeMembershipRemoval UtilityService MobileConnectTicket MobileLoginHandoff OAuthAuthCode OAuthClient OAuthGrant OAuthGrantSite OAuthToken
OpenMeteoRequestLedger Passkey RevokedWebSession SessionCarryover Site SiteCalendarReturn
SiteCalendarSubscription SiteCalendarTripForecast SiteDayYearFile SiteDetectedChargeDismissal
SiteHistoryBackfill SiteHistoryOnboarding SiteIgnoredLocation SiteLoadProfile SiteMember
SiteProcessedCalendarTrip SiteSolarLayout SiteSystemCost SiteTariffReattribution SiteUtility
SolarAnalysisSnapshot SolarForecastCache SolarForecastHistory SolarForecastRefreshLease SolarHealthMonth
SystemAnnouncement SystemConnection Tariff TariffEffectivePeriod
TariffReferencePeriod TariffSchedule TariffSeason TariffSelection TariffSelectionOriginal
TariffSelectionVerification TariffUrdbSource TeslaTariffSyncAttempt TrmnlInstallation TrmnlManageHandoff
User VehicleSocSnapshot WebAuthnChallenge`.trim().split(/\s+/);

async function reset(db) {
    const tables = clear.map(name => 'public."' + name + '"').join(', ');
    await db.query('LOCK TABLE ' + tables + ' IN ACCESS EXCLUSIVE MODE');
    const actual = await db.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace
        AND relkind IN ('r','p','m','f')`);
    requireSafe(actual.rows.map(r => r.relname).sort().join() === [...clear, ...keep].sort().join(),
        'Unreviewed table inventory. Review reset scope.');
    const pending = await db.query(`SELECT 1 WHERE
        EXISTS (SELECT FROM public."BatteryHold" WHERE verify_due_at IS NOT NULL
            OR (status = 'restored' OR (status = 'cancelled' AND restore_reason = 'reserve_changed'
                AND restored_at IS NOT NULL AND acknowledged_at IS NOT NULL)) IS NOT TRUE)
        OR EXISTS (SELECT FROM public."BatteryHoldStartClaim" WHERE expires_at > now())
        OR EXISTS (SELECT FROM public."ArchiveErasure" WHERE verified_at IS NULL)
        OR EXISTS (SELECT FROM public."ArchiveObjectTombstone")
        -- TRUNCATE skips the row triggers that track external object cleanup.
        OR EXISTS (SELECT FROM public."EnergyDayArchive" WHERE archive_object IS NOT NULL)
        OR EXISTS (SELECT FROM public."SiteDayYearFile")`);
    requireSafe(!pending.rowCount, 'Resolve reserve or archive obligations before resetting.');
    await db.query('TRUNCATE TABLE ' + tables + ' RESTRICT');
}

async function migrate(db, version, file) {
    const sql = readFileSync(file.path, 'utf8');
    requireSafe(!/\{\{/.test(sql), 'Migration requires separate provisioning.');
    // Strip only the repository's outer wrapper. SPI rejects transaction control
    // inside EXECUTE, so a file cannot commit ahead of its ledger entry.
    const body = sql.replace(/^((?:\s*--[^\n]*\n)*\s*)BEGIN;([\s\S]*)COMMIT;\s*$/i, '$1$2');
    requireSafe(!body.includes('$dev_file$') && !body.includes('$dev_block$'), 'Reserved SQL delimiter.');
    await db.query('DO $dev_block$ BEGIN EXECUTE $dev_file$' + body + '$dev_file$; END $dev_block$');
    await db.query('INSERT INTO supabase_migrations.schema_migrations(version,name,statements) VALUES ($1,$2,$3)',
        [version, file.name, [body]]);
}

// Compare row versions without ever fetching job commands. A schedule written in
// a subtransaction can have a different xmin from its parent transaction.
async function activeJobs(db) {
    if (!(await db.query("SELECT to_regclass('cron.job') IS NOT NULL AS installed")).rows[0].installed) return [];
    return (await db.query(`SELECT jobid, xmin::text AS revision, ctid::text AS location,
        CASE WHEN jobname IN ('restore-reserve-trigger', 'calendar-retention-trigger')
            THEN jobname ELSE 'job #' || jobid END AS label FROM cron.job WHERE active`)).rows;
}

export async function maintain(db, argv, files = inventory()) {
    const { target, mode } = options(argv);
    const write = mode !== 'status';
    await db.query(write ? 'BEGIN' : 'BEGIN READ ONLY');
    try {
        await db.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '90s'; SET LOCAL search_path = public, extensions");
        if (write) await db.query('LOCK TABLE pwusage_env.environment IN SHARE MODE');
        const marker = await db.query(`SELECT name, to_regclass('pwusage_env.copy_scope') IS NULL AS live
            FROM pwusage_env.environment`);
        requireSafe(marker.rowCount === 1 && marker.rows[0].live
            && marker.rows[0].name === (target === 'local' ? 'local' : 'dev'), 'Wrong target marker or scratch database.');
        if (write) await db.query('LOCK TABLE supabase_migrations.schema_migrations IN SHARE ROW EXCLUSIVE MODE');
        const local = [...files.keys()].sort();
        const pending = async () => plan(local, (await db.query('SELECT version FROM supabase_migrations.schema_migrations'))
            .rows.map(row => row.version)).pending;
        const versions = await pending();
        const paused = [];
        let restoreRescheduled = false;
        if (write) {
            const before = versions.length ? await activeJobs(db) : [];
            for (const version of versions) await migrate(db, version, files.get(version));
            requireSafe(!(await pending()).length, 'Incomplete migration ledger.');
            // Preserve a running Preview restore schedule across trusted migrations.
            // Never enable a previously disabled callback or start one on local.
            if (versions.length) {
                const after = await activeJobs(db);
                const unchanged = job => before.some(old => old.jobid === job.jobid
                    && old.revision === job.revision && old.location === job.location);
                if (mode === 'deploy') {
                    requireSafe(before.length === after.length && after.every(unchanged),
                        'Active cron changes require manual schedule review. See docs/dev-database-copy.md.');
                }
                const restore = 'restore-reserve-trigger';
                const preserveRestore = target === 'preview' && before.some(job => job.label === restore);
                requireSafe(!preserveRestore || after.some(job => job.label === restore),
                    'Migration would stop Battery Saver restoration. Coordinate the schedule change separately.');
                for (const job of after) {
                    if (unchanged(job)) continue;
                    if (preserveRestore && job.label === restore) {
                        restoreRescheduled = true;
                        continue;
                    }
                    await db.query('SELECT cron.alter_job($1::bigint, active => false)', [job.jobid]);
                    paused.push(job.label);
                }
            }
            if (mode === 'reset') await reset(db);
        }
        await db.query('COMMIT');
        return { versions, paused, restoreRescheduled };
    } catch (error) {
        await db.query('ROLLBACK');
        throw error;
    }
}

async function main() {
    const argv = process.argv.slice(2);
    const args = options(argv);
    const db = new pg.Client({ ...connection(args.target, args.mode), connectionTimeoutMillis: 10000 });
    try {
        await db.connect();
        const { versions, paused, restoreRescheduled } = await maintain(db, argv);
        if (restoreRescheduled) console.warn('Preview restore-reserve-trigger was rescheduled and remains active.');
        if (paused.length) console.warn('Paused jobs:', paused.join(', '),
            'Review immediately. See docs/dev-database-copy.md before resuming Preview traffic.');
        console.log(args.target, args.mode, 'complete.', args.mode === 'status' ? 'Pending' : 'Applied', versions.length, versions.join(' '));
    } finally {
        await db.end();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main().catch(error => {
        console.error(error instanceof Refusal ? error.message : 'Dev maintenance failed. Check the target, marker and migration history.');
        process.exitCode = 1;
    });
}
