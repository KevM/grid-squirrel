import { ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const ci = workflow('ci.yml');
const job = name => ci.split(`\n  ${name}:\n`)[1]?.split(/^  [\w-]+:$/m)[0] ?? '';
test('migration verification runs in isolation without live database or archive access', () => {
    const worker = job('verify-db');
    ok(!worker.includes('concurrency:'));
    ok(!worker.includes('continue-on-error'));
    ok(worker.includes('persist-credentials: false'));
    ok(worker.includes("outputs.migrations == 'true' || needs.check-db-changes.outputs.dev_copy == 'true'"));
    ok(!/secrets\.|db dump|DATABASE_URL|copy-dev-archive-objects|R2_|DROP SCHEMA/i.test(worker));
    for (const check of ['dev-concurrency.test.mjs', 'dev-copy-policy/checks.mts',
        'test-dev-migrations.sh']) {
        ok(worker.includes(check), check);
    }
});

test('the required PR check rejects cancelled, failed or unexpectedly skipped rehearsals', () => {
    const gate = job('verify-db-result');
    ok(gate.includes('name: Verify Migrations (Prod -> Dev)'));
    ok(gate.includes('needs: [check-db-changes, verify-db]'));
    ok(gate.includes("if: always() && github.event_name == 'pull_request'"));
    ok(job('check-db-changes').includes(
        "db_unchanged: ${{ steps.filter.outputs.migrations == 'false' && steps.filter.outputs.dev_copy == 'false' }}"));
    ok(gate.includes('FILTER: ${{ needs.check-db-changes.result }}'));
    ok(gate.includes('UNCHANGED: ${{ needs.check-db-changes.outputs.db_unchanged }}'));
    ok(gate.includes('COPY: ${{ needs.verify-db.result }}'));
    ok(!gate.includes('continue-on-error'));
    ok(!gate.includes('      - uses:'));
    const script = gate.split('        run: |\n')[1];
    ok(script);
    for (const FILTER of ['success', 'failure', 'cancelled', 'skipped']) {
        for (const UNCHANGED of ['true', 'false', '']) {
            for (const COPY of ['success', 'failure', 'cancelled', 'skipped']) {
                const expected = FILTER === 'success' && (
                    (UNCHANGED === 'true' && COPY === 'skipped') ||
                    (UNCHANGED === 'false' && COPY === 'success'));
                const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', script], {
                    env: { FILTER, UNCHANGED, COPY }, stdio: 'ignore',
                });
                ok(result.status === (expected ? 0 : 1), `${FILTER}/${UNCHANGED}/${COPY}`);
            }
        }
    }
    const preview = job('deploy-preview');
    ok(preview.includes('needs: [test, build, verify-db-result, check-db-changes, scope]'));
    ok(preview.includes("needs.verify-db-result.result == 'success'"));
    ok(preview.includes("contains(github.event.pull_request.labels.*.name, 'preview')"));
    ok(preview.includes("group: vercel-preview-beta"));
    ok(!preview.includes("'skipped'"));
});

const freshnessScript = job('verify-db-result').split('          script: |\n')[1].split('\n      - name:')[0];
const check = new Function('context', 'github', 'core', 'return (async () => {' + freshnessScript + '})()');

test('the required check rejects stale reruns and retargeted stacks', async () => {
    const tested = { number: 1, head: { sha: 'child' }, base: { ref: 'parent', sha: 'original' } };
    for (const [head, ref, sha, expected, parent = 'original', second = 'child'] of [
        ['child', 'parent', 'advanced', true, 'advanced'],
        ['child', 'parent', 'original', false, 'stale'],
        ['child', 'parent', 'original', false, 'original', 'other'],
        ['child', 'parent', 'original', true],
        ['child', 'parent', 'advanced', false],
        ['child', 'main', 'original', false],
        ['new', 'parent', 'original', false],
    ]) {
        let passed = true;
        await check({ repo: { owner: 'org', repo: 'repo' }, sha: 'merge', payload: { pull_request: tested } }, { rest: {
            repos: { getCommit: async ({ ref }) => {
                ok(ref === 'merge');
                return { data: { parents: [{ sha: parent }, { sha: second }] } };
            } },
            pulls: { get: async () => ({ data: { state: 'open', head: { sha: head }, base: { ref } } }),
                list: async () => ({ data: [] }) },
            git: { getRef: async () => ({ data: { object: { sha } } }) },
        } }, { setFailed() { passed = false; } });
        ok(passed === expected);
    }
});

test('only a proven forward move of direct main with unchanged migration inputs is safe', async () => {
    const tested = { number: 1, head: { sha: 'child' }, base: { ref: 'main', sha: 'original' } };
    const file = filename => ({ status: 'modified', filename });
    async function passes(overrides = {}, { first = 'original', state = 'open', head = 'child', ref = 'main' } = {}) {
        let passed = true;
        const comparison = {
            status: 'ahead', base_commit: { sha: 'original' }, merge_base_commit: { sha: 'original' },
            commits: [{ sha: 'advanced' }], files: [file('cmd/next-app/src/lib/holidays.ts')],
            ...overrides,
        };
        await check({ repo: { owner: 'org', repo: 'repo' }, sha: 'merge', payload: { pull_request: tested } }, { rest: {
            repos: {
                getCommit: async () => ({ data: { parents: [{ sha: first }, tested.head] } }),
                compareCommitsWithBasehead: async ({ basehead }) => {
                    ok(basehead === 'original...advanced');
                    return { data: comparison };
                },
            },
            pulls: {
                get: async () => ({ data: { ...tested, state, head: { sha: head }, base: { ref, sha: 'advanced' } } }),
                list: async () => ({ data: [] }),
            },
            git: { getRef: async () => ({ data: { object: { sha: 'advanced' } } }) },
        } }, { setFailed() { passed = false; } });
        return passed;
    }
    ok(await passes());
    for (const change of [{ first: 'unknown' }, { state: 'closed' }, { head: 'new' }, { ref: 'other' }]) {
        ok(!await passes({}, change));
    }
    // Exercise every DB filter glob so adding a verifier input also updates the gate.
    const filters = job('check-db-changes').split('            migrations:\n')[1];
    const inputs = [...filters.matchAll(/- '([^']+)'/g)].map(match => match[1].replace(/\*+/g, 'fixture'));
    for (const path of [
        ...inputs, 'cmd/next-app/scripts/home-rollout-readiness.sql', '.github/workflows/pr.yml',
        'cmd/next-app/package-lock.json', 'docs/database-backups.md',
    ]) {
        ok(!await passes({ files: [file('README.md'), file(path)] }), path);
        ok(!await passes({ files: [{ status: 'renamed', previous_filename: path, filename: 'elsewhere' }] }), path);
    }
    for (const evidence of [
        { status: 'diverged' }, { status: 'behind' }, { merge_base_commit: { sha: 'other' } },
        { too_large: true }, { base_commit: null }, { commits: [{ sha: 'other' }] }, { files: undefined }, { files: [] },
        { files: Array(300).fill(file('README.md')) }, { files: [{}] },
        { files: [{ status: 'renamed', filename: 'elsewhere' }] },
    ]) ok(!await passes(evidence));
});

test('stacked checks require the current open PR and both live parents at every layer', async () => {
    const repo = { full_name: 'org/repo' };
    const branch = ref => ({ ref, sha: ref + '-tip', repo });
    const pr = (number, head, base) => ({
        number, state: 'open', head: branch(head), base: branch(base), merge_commit_sha: head + '-merge',
    });
    for (const scenario of ['current', 'advanced root', 'advanced parent', 'closed', 'retargeted',
        'other head', 'other merge', 'wrong repo', 'extra parent', 'cycle', 'missing parent']) {
        const child = pr(3, 'child', 'middle');
        const middle = pr(2, 'middle', 'bottom');
        const bottom = pr(1, 'bottom', 'main');
        const parents = {
            'child-merge': ['middle-merge', 'child-tip'],
            'middle-merge': ['bottom-merge', 'middle-tip'],
            'bottom-merge': ['main-tip', 'bottom-tip'],
        };
        if (scenario === 'closed') bottom.state = 'closed';
        if (scenario === 'retargeted') middle.base = branch('other');
        if (scenario === 'other head') parents['middle-merge'][1] = 'old';
        if (scenario === 'other merge') middle.merge_commit_sha = 'new-merge';
        if (scenario === 'wrong repo') bottom.head.repo = { full_name: 'other/repo' };
        if (scenario === 'extra parent') parents['bottom-merge'].push('third');
        if (scenario === 'cycle') {
            bottom.base = branch('middle');
            parents['bottom-merge'][0] = 'middle-merge';
        }
        let passed = true;
        await check({ repo: { owner: 'org', repo: 'repo' }, sha: 'child-merge',
            payload: { pull_request: child } }, { rest: {
            repos: { getCommit: async ({ ref }) => ({
                data: { parents: parents[ref].map(sha => ({ sha })) },
            }) },
            pulls: {
                get: async () => ({ data: child }),
                list: async ({ head }) => ({ data: [middle, bottom].filter(p =>
                    head === 'org:' + p.head.ref && !(scenario === 'missing parent' && p === bottom)) }),
            },
            git: { getRef: async ({ ref }) => {
                const name = ref.slice('heads/'.length);
                const changed = (scenario === 'advanced root' && name === 'main') ||
                    (scenario === 'advanced parent' && name === 'middle');
                return { data: { object: { sha: changed ? 'new' : branch(name).sha } } };
            } },
        } }, { setFailed() { passed = false; } });
        ok(passed === (scenario === 'current'), scenario);
    }
});

test('push and manual releases queue together and reject out-of-order admission and mid-migration supersession', t => {
    const release = workflow('production.yml');
    ok(job('release').includes("github.event_name == 'workflow_dispatch'"));
    ok(job('release').includes("github.ref == 'refs/heads/main'"));
    ok(job('release').includes('uses: ./.github/workflows/production.yml'));
    ok(release.includes('\nconcurrency:\n  group: pwusage-production\n  queue: max\n  cancel-in-progress: false\n'));
    const guards = release.split('      - name: Require current main\n').slice(1)
        .map(step => step.split('        run: |\n')[1].split('\n      - ')[0]);
    ok(guards.length === 3);
    ok(guards.every(script => script === guards[0]));
    const dir = mkdtempSync(join(tmpdir(), 'release-guard-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const git = (...args) => {
        const result = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
            { cwd: dir, encoding: 'utf8' });
        ok(result.status === 0);
        return result.stdout.trim();
    };
    git('init', '-q', '-b', 'main');
    git('remote', 'add', 'origin', dir);
    const commit = path => {
        mkdirSync(join(dir, path, '..'), { recursive: true });
        writeFileSync(join(dir, path), 'fixture');
        git('add', path);
        git('commit', '--no-gpg-sign', '-qm', 'fixture');
        return git('rev-parse', 'HEAD');
    };
    const current = candidate => spawnSync('/bin/bash', ['-ec', guards[0]], {
        cwd: dir, env: { GITHUB_SHA: candidate, HOME: dir, PATH: process.env.PATH }, stdio: 'ignore',
    }).status === 0;
    const first = commit('cmd/next-app/app.ts');
    ok(current(first));
    commit('docs/guide.md');
    commit('cmd/ios-app/App.swift');
    ok(current(first));
    let previous = first;
    for (const path of [...job('check-db-changes').split('web:\n')[1].split('migrations:')[0]
        .matchAll(/- '([^']+)'/g)].map(match => match[1].replace('**', 'new'))) {
        const next = commit(path);
        ok(!current(previous));
        ok(current(next));
        previous = next;
    }
    git('remote', 'remove', 'origin');
    ok(!current(previous));
});

test('a missing plan or skipped required backup cannot look like a successful release', () => {
    const deploy = workflow('production.yml').split('\n  deploy:\n')[1];
    const gate = deploy.split('        run: |\n')[1].split('\n      #')[0];
    ok(gate.includes('case "$PENDING:$BACKUP:$MIGRATE"'));
    for (const PENDING of ['true', 'false', '']) {
        for (const BACKUP of ['success', 'failure', 'cancelled', 'skipped']) {
            for (const MIGRATE of ['success', 'failure', 'cancelled', 'skipped']) {
                const expected = (PENDING === 'true' && BACKUP === 'success' && MIGRATE === 'success') ||
                    (PENDING === 'false' && BACKUP === 'skipped' && MIGRATE === 'skipped');
                const result = spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', gate], {
                    env: { PENDING, BACKUP, MIGRATE }, stdio: 'ignore',
                });
                ok(result.status === (expected ? 0 : 1));
            }
        }
    }
});

test('the backup runbook distinguishes pending production migrations from isolated PR checks', () => {
    const guide = workflow('../../docs/database-backups.md').split('## What runs')[1].split('###')[0];
    const trigger = guide.split('\n').find(line => line.startsWith('| `pre-migration`')) ?? '';
    ok(/pending migrations/i.test(trigger) && /manual dispatch/i.test(trigger));
    ok(/disposable PostgreSQL/i.test(guide) && /without copying production data/i.test(guide));
});

test('ignored events skip the PR caller before it can publish or cancel checks', () => {
    const pr = workflow('pr.yml');
    ok(!ci.includes('\n  pull_request:'));
    ok(ci.includes('\n  workflow_call:'));
    ok(pr.includes('types: [opened, synchronize, reopened, edited, labeled]'));
    ok(pr.includes('uses: ./.github/workflows/ci.yml'));
    ok(!pr.includes('concurrency:'));
    ok(!/secrets\.DATABASE_URL|BACKUP_BLOB_READ_WRITE_TOKEN|DISCORD_WEBHOOK|secrets: inherit/.test(pr));
    ok(pr.split('    paths:\n')[1].split('\n\n')[0] === ci.split('    paths:\n')[1].split('\n  workflow_call:')[0]);
    ok(ci.includes('group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}'));
    ok(ci.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
    const condition = pr.match(/^    if: (.+)$/m)?.[1];
    ok(condition);
    const run = new Function('github', 'return ' + condition);
    for (const [action, label, retarget, expected] of [
        ['edited', '', false, false], ['labeled', 'other', false, false],
        ['edited', '', true, true], ['labeled', 'preview', false, true],
        ['opened', '', false, true], ['reopened', '', false, true],
        ['synchronize', '', false, true],
    ]) {
        const event = { action, label: { name: label }, changes: { base: retarget } };
        ok(run({ event }) === expected, action);
    }
});

test('skipped jobs never expose unevaluated expressions in their titles', () => {
    for (const file of ['ci.yml', 'pr.yml']) {
        ok(!/^    name: .*\$\{\{/m.test(workflow(file)), file);
    }
    ok(job('test').includes('name: Run Tests\n'));
    ok(job('build').includes('name: Build App\n'));
    ok(job('test-suite').includes("suite: [solar, '1/2', '2/2']"));
});

test('Preview applies trusted main before checking out the PR or deploying', () => {
    const preview = job('deploy-preview');
    const steps = [
        'ref: refs/heads/main', 'npm ci --ignore-scripts --omit=dev', 'id: request',
        'git diff --quiet', 'git ls-remote', 'DEV_DATABASE_URL: ${{ secrets.DEV_DATABASE_URL }}',
        'node scripts/manage-dev-database.mjs preview deploy', 'uses: actions/checkout@',
        'uses: actions/download-artifact@', 'id: deploy_preview', 'Assign and verify both beta hostnames',
    ];
    let pos = 0;
    for (const step of steps) {
        pos = preview.indexOf(step, pos);
        ok(pos >= 0, step);
    }
    ok(!preview.includes('continue-on-error'));
    ok(preview.includes("Apply and verify main migrations on shared Preview\n        if: steps.request.outputs.requested == 'true'"));
    ok(workflow('pr.yml').includes('DEV_DATABASE_URL: ${{ secrets.DEV_DATABASE_URL }}'));
    ok(ci.match(/secrets\.DEV_DATABASE_URL/g)?.length === 1);
});

test('Preview migration comparison blocks branch SQL in either directory', () => {
    const diff = job('deploy-preview').split('\n').find(line => line.includes('git diff --quiet'));
    ok(diff);
    const cwd = mkdtempSync(join(tmpdir(), 'preview-diff-'));
    const git = (...args) => {
        const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
        ok(result.status === 0, result.stderr);
        return result.stdout.trim();
    };
    try {
        git('init', '-q');
        const commit = () => {
            git('add', '.');
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '-qm', 'fixture');
            return git('rev-parse', 'HEAD');
        };
        const matches = sha => spawnSync('bash', ['-c', diff.split(' ||')[0]], {
            cwd, env: { PATH: process.env.PATH, GITHUB_SHA: sha },
        }).status === 0;
        const dirs = ['cmd/next-app/db-migrations', 'cmd/next-app/supabase/migrations'];
        for (const dir of dirs) {
            mkdirSync(join(cwd, dir), { recursive: true });
            writeFileSync(join(cwd, dir, 'fixture.sql'), 'SELECT 1');
        }
        const main = commit();
        writeFileSync(join(cwd, 'app.ts'), 'export {}');
        commit();
        ok(matches(main));
        for (const dir of dirs) {
            const before = git('rev-parse', 'HEAD');
            writeFileSync(join(cwd, dir, 'fixture.sql'), 'SELECT 2');
            commit();
            ok(!matches(before));
        }
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});
