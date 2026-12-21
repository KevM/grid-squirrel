import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

// Supabase records the digits before the first underscore, including two
// historical YYYYMMDD_HHMMSS files whose ledger versions have eight digits.
export function versions() {
    const files = ['db-migrations', 'supabase/migrations'].flatMap(dir => {
        try {
            return readdirSync(dir).filter(file => file.endsWith('.sql'));
        } catch (error) {
            if (dir === 'supabase/migrations' && error.code === 'ENOENT') return [];
            throw error;
        }
    });
    return parseVersions(files);
}

export function parseVersions(files) {
    const ids = new Map();
    for (const file of files) {
        const id = /^(\d{14}|\d{8})_[\w-]+\.sql$/.exec(file)?.[1];
        if (!id || (ids.has(id) && ids.get(id) !== file)) throw new Error('Invalid migration inventory');
        ids.set(id, file);
    }
    if (!ids.size) throw new Error('Missing migration inventory');
    return [...ids.keys()].sort();
}

export function plan(local, applied) {
    const known = new Set(applied);
    if (!known.size || known.size !== applied.length || applied.some(id => !local.includes(id))) {
        throw new Error('Unexpected migration history');
    }
    const latest = [...known].sort().at(-1);
    const pending = local.filter(id => !known.has(id));
    const gaps = pending.filter(id => id < latest);
    // #684 shipped customer deactivation before the two earlier #687 files.
    // Never authorize arbitrary historical SQL on a later deployment.
    if (gaps.length && (latest !== '20261220185801' ||
        gaps.some(id => !['20261220183006', '20261220183007'].includes(id)))) {
        throw new Error('Unreviewed migration gap');
    }
    return { pending, includeAll: gaps.length > 0 };
}

async function history(connection) {
    const { default: pg } = await import('pg');
    const client = new pg.Client({ ...connection, connectionTimeoutMillis: 15000, query_timeout: 30000 });
    try {
        await client.connect();
        const result = await client.query('SELECT version FROM supabase_migrations.schema_migrations');
        return result.rows.map(row => row.version);
    } finally {
        await client.end();
    }
}

export function checkAppendOnly(base, local) {
    if (base.some((id, index) => id !== local[index])) throw new Error('Migration history must be append-only');
}

export async function reconcile(mode, local, read, apply) {
    const { pending, includeAll } = plan(local, await read());
    if (mode === 'inspect') return pending.length > 0;
    if (!pending.length) return;
    if (mode !== 'apply') throw new Error('Pending migrations');
    await apply(includeAll);
    if (plan(local, await read()).pending.length) throw new Error('Incomplete migration');
}

// Report only fixed stage labels. Database and CLI errors may contain private data.
let stage = 'inventory';
async function main(mode) {
    if (mode === 'check-pr') {
        const changes = spawnSync('git', ['diff', '--exit-code', '--no-renames', '--diff-filter=DMT',
            'HEAD^1', 'HEAD', '--', 'db-migrations/*.sql', 'supabase/migrations/*.sql'], { stdio: 'ignore' });
        if (changes.status !== 0) throw new Error('Existing migrations cannot be edited or removed');
        const result = spawnSync('git', ['ls-tree', '-r', '--name-only', 'HEAD^1', '--',
            'db-migrations', 'supabase/migrations'], { encoding: 'utf8' });
        if (result.status !== 0) throw new Error('Missing PR base');
        const files = result.stdout.split('\n').filter(file => file.endsWith('.sql'));
        checkAppendOnly(parseVersions(files.map(file => file.split('/').at(-1))), versions());
        return;
    }
    if (!['inspect', 'apply', 'verify'].includes(mode)) throw new Error('Invalid mode');
    stage = 'connection configuration';
    const url = new URL(process.env.DATABASE_URL);
    if (url.hostname.endsWith('.pooler.supabase.com') && url.port === '6543') url.port = '5432';
    const { resolveDatabaseConnection } = await import('../src/lib/db-ssl.ts');
    const connection = resolveDatabaseConnection(url.href, {});
    if (!connection.ssl) throw new Error('Remote TLS required');
    stage = 'inventory';
    const local = versions();
    const pending = await reconcile(mode, local, async () => {
        stage = 'ledger read';
        const applied = await history(connection);
        stage = 'ledger comparison';
        return applied;
    }, includeAll => {
        stage = 'migration application';
        // The CLI must verify the same server as the ledger reader. Only the
        // public CA goes on disk, and URL-provided TLS overrides were stripped.
        const dir = mkdtempSync(join(tmpdir(), 'migration-ca-'));
        try {
            const ca = join(dir, 'root.crt');
            writeFileSync(ca, connection.ssl.ca);
            const target = new URL(connection.connectionString);
            target.searchParams.set('sslmode', 'verify-full');
            target.searchParams.set('sslrootcert', ca);
            const result = spawnSync('supabase', ['migration', 'up', '--yes',
                ...(includeAll ? ['--include-all'] : []), '--db-url', target.href], { stdio: 'ignore' });
            if (result.status !== 0) throw new Error('Migration failed');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
    if (mode === 'inspect') console.log('pending=' + pending);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv[2]).catch(() => {
        console.error(process.argv[2] === 'check-pr'
            ? 'Cannot verify append-only migration order. Check the PR base and migration timestamps.'
            : 'Production migration check failed at ' + stage + '. Deployment blocked.');
        process.exitCode = 1;
    });
}
