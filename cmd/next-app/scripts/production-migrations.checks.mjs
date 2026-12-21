import { ok, rejects, throws } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { checkAppendOnly, parseVersions, plan, reconcile, versions } from './production-migrations.mjs';

const local = versions();
const before = local.filter(id => id <= '20261220183004' || id === '20261220185801');

test('the #684 ledger permits just the reviewed gaps and retries after partial progress', async () => {
    for (const applied of [before, [...before, '20261220183006']]) {
        let calls = 0;
        await reconcile('apply', local, () => calls ? local : applied, includeAll => {
            ok(includeAll);
            calls++;
        });
        ok(calls === 1);
    }
});

test('normal upgrades stay ordered, and a failed verification blocks deployment', async () => {
    const missing = local.slice(0, -1);
    ok(!plan(local, missing).includeAll);
    let writes = 0;
    await rejects(reconcile('verify', local, () => before, () => writes++), /Pending/);
    await rejects(reconcile('verify', local, () => missing, () => writes++), /Pending/);
    await reconcile('verify', local, () => local, () => writes++);
    ok(writes === 0);
    await rejects(reconcile('apply', local, () => missing, () => writes++), /Incomplete/);
    ok(writes === 1);
});

test('reject empty, unknown, duplicate and unreviewed gaps including a later rollback', () => {
    for (const rows of [[], [...before, '99999999999999'], [...before, before[0]],
        before.slice(1), local.filter(id => id !== '20261220183007')]) {
        throws(() => plan(local, rows));
    }
});

test('PRs must append after the current base, including on stacked merges', () => {
    throws(() => checkAppendOnly(before, local));
    checkAppendOnly(local.slice(0, -1), local);
    checkAppendOnly(local, local);
    ok(local.includes('20260522') && local.includes('20260524'));
    throws(() => parseVersions(['20261220185801_a.sql', '20261220185801_b.sql']));
});

test('only a backed-up main migration job can apply, and every production deploy checks history', () => {
    const ci = readFileSync('../../.github/workflows/ci.yml', 'utf8');
    const migrate = ci.split('\n  migrate:\n')[1].split('\n  deploy:\n')[0];
    const deploy = ci.split('\n  deploy:\n')[1].split('\n  check-db-changes:\n')[0];
    ok(migrate.includes('needs: [backup, check-db-changes]'));
    ok(migrate.includes("github.ref == 'refs/heads/main'"));
    ok(migrate.includes('production-migrations.mjs apply'));
    ok(ci.split('production-migrations.mjs apply').length === 2);
    ok(ci.includes("migrations:\n              - 'cmd/next-app/db-migrations/**'\n              - 'cmd/next-app/scripts/production-migrations.mjs'"));
    const verify = deploy.indexOf('production-migrations.mjs verify');
    ok(verify > 0 && verify < deploy.indexOf('uses: amondnet/vercel-action'));
    ok(!deploy.includes('continue-on-error'));
    ok(ci.includes('production-migrations.mjs check-pr'));
    ok(ci.includes('test-dev-migrations.sh --production-order'));
});

test('check-pr rejects edits and renames even with identical version numbers', t => {
    const cwd = mkdtempSync(join(tmpdir(), 'migration-order-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => {
        const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
            '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, stdio: 'ignore' });
        ok(result.status === 0);
    };
    const check = () => spawnSync(process.execPath, [
        fileURLToPath(new URL('./production-migrations.mjs', import.meta.url)), 'check-pr',
    ], { cwd, stdio: 'ignore' }).status;
    git('init', '-q');
    const dir = join(cwd, 'db-migrations');
    mkdirSync(dir);
    const file = join(dir, '20261220183006_first.sql');
    writeFileSync(file, 'SELECT 1;');
    git('add', '.');
    git('commit', '-qm', 'base');
    writeFileSync(join(dir, '20261220183007_next.sql'), 'SELECT 2;');
    git('add', '.');
    git('commit', '-qm', 'append');
    ok(check() === 0);
    writeFileSync(file, 'SELECT 3;');
    git('commit', '-qam', 'edit');
    ok(check() === 1);
    renameSync(file, join(dir, '20261220183006_renamed.sql'));
    git('add', '.');
    git('commit', '-qm', 'rename');
    ok(check() === 1);
});
