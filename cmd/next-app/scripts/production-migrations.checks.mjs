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
    const release = readFileSync('../../.github/workflows/production.yml', 'utf8');
    ok(ci.includes('uses: ./.github/workflows/production.yml'));
    ok(release.includes("github.ref == 'refs/heads/main'"));
    ok(release.includes("if: needs.inventory.outputs.pending == 'true'"));
    ok(release.includes('kind: pre-migration'));
    const migrate = release.split('\n  migrate:\n')[1].split('\n  deploy:\n')[0];
    const deploy = release.split('\n  deploy:\n')[1];
    ok(migrate.includes('needs: backup'));
    ok(deploy.includes('Require the planned migration outcome'));
    ok(migrate.includes('production-migrations.mjs apply'));
    ok(release.split('production-migrations.mjs apply').length === 2);
    ok(ci.includes("migrations:\n              - 'cmd/next-app/db-migrations/**'\n              - 'cmd/next-app/scripts/production-migrations.mjs'"));
    const verify = deploy.indexOf('production-migrations.mjs verify');
    ok(verify > 0 && verify < deploy.indexOf('uses: amondnet/vercel-action'));
    ok(!deploy.includes('continue-on-error'));
    ok(ci.includes('production-migrations.mjs check-pr'));
    ok(ci.includes('test-dev-migrations.sh --production-order'));
});

function migrationRepo(t) {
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
    return { cwd, git, check };
}

test('check-pr rejects edits and renames even with identical version numbers', t => {
    const { cwd, git, check } = migrationRepo(t);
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

test('a newer web push or dispatch inherits every pending version and blocks rollback to an older inventory', async () => {
    const older = [...local, '20261222000001'];
    const newer = [...older, '20261222000002'];
    let ledger = local;
    const read = () => ledger;
    const forbidden = () => { throw new Error('unexpected write'); };
    ok(await reconcile('inspect', newer, read, forbidden) === true);
    await rejects(reconcile('verify', newer, read, forbidden), /Pending/);
    await reconcile('apply', newer, read, all => {
        ok(!all);
        ledger = newer;
    });
    ok(await reconcile('inspect', newer, read, forbidden) === false);
    await reconcile('verify', newer, read, forbidden);
    await rejects(reconcile('inspect', older, read, forbidden), /Unexpected/);
    await rejects(reconcile('apply', older, read, forbidden), /Unexpected/);
});

test('a passing stack becomes out of order after another branch squash merges first', t => {
    const { cwd, git, check } = migrationRepo(t);
    const append = id => {
        writeFileSync(join(cwd, 'db-migrations', id + '_fixture.sql'), 'SELECT 1;');
        git('add', '.');
        git('commit', '-qm', 'append ' + id);
    };
    git('init', '-q', '-b', 'main');
    mkdirSync(join(cwd, 'db-migrations'));
    append('20261222000001');
    git('switch', '-c', 'parent');
    append('20261222000002');
    git('switch', '-c', 'child');
    append('20261222000003');
    ok(check() === 0);
    git('switch', 'main');
    git('merge', '--squash', 'parent');
    git('commit', '-qm', 'squash parent');
    append('20261222000004');
    git('merge', '--no-ff', '-m', 'test retargeted child', 'child');
    ok(check() === 1);
});

test('overlapping verification fails during a write and a successor resumes from the committed ledger', async () => {
    const first = [...local, '20261222000001'];
    const next = [...first, '20261222000002'];
    let ledger = local;
    const read = () => ledger;
    const started = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const running = reconcile('apply', first, read, async () => {
        started.resolve();
        await finish.promise;
        ledger = first;
    });
    await started.promise;
    try {
        await rejects(reconcile('verify', next, read), /Pending/);
        ok(await reconcile('inspect', next, read));
    } finally {
        finish.resolve();
        await running;
    }
    await reconcile('apply', next, read, all => {
        ok(!all && ledger === first && plan(next, ledger).pending.length === 1);
        ledger = next;
    });
    await reconcile('verify', next, read);
    await rejects(reconcile('verify', first, read), /Unexpected/);
});
