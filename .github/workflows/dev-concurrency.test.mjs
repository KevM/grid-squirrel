import { ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
    ok(gate.includes("if: always() && github.event_name == 'pull_request' && (github.event.action != 'labeled' || github.event.label.name == 'preview')"));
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

test('the required check rejects stale reruns and retargeted stacks', async () => {
    const script = job('verify-db-result').split('          script: |\n')[1].split('\n      - name:')[0];
    const check = new Function('context', 'github', 'core', 'return (async () => {' + script + '})()');
    const tested = { number: 1, head: { sha: 'child' }, base: { ref: 'parent', sha: 'original' } };
    for (const [head, ref, sha, expected] of [
        ['child', 'parent', 'original', true],
        ['child', 'parent', 'advanced', false],
        ['child', 'main', 'original', false],
        ['new', 'parent', 'original', false],
    ]) {
        let passed = true;
        await check({ payload: { pull_request: tested } }, { rest: {
            pulls: { get: async () => ({ data: { state: 'open', head: { sha: head }, base: { ref } } }) },
            git: { getRef: async () => ({ data: { object: { sha } } }) },
        } }, { setFailed() { passed = false; } });
        ok(passed === expected);
    }
});

test('push and manual releases queue together and reject out-of-order admission and mid-migration supersession', () => {
    const release = workflow('production.yml');
    ok(job('release').includes("github.event_name == 'workflow_dispatch'"));
    ok(job('release').includes("github.ref == 'refs/heads/main'"));
    ok(job('release').includes('uses: ./.github/workflows/production.yml'));
    ok(release.includes('\nconcurrency:\n  group: pwusage-production\n  queue: max\n  cancel-in-progress: false\n'));
    const guards = release.split('      - name: Require current main\n').slice(1)
        .map(step => step.split('        run: |\n')[1].split('\n      - ')[0]);
    ok(guards.length === 3);
    ok(guards.every(script => script === guards[0]));
    const current = (candidate, tip) => {
        // Stub the only Git operation. No remote or runner credentials.
        const script = 'git() { [[ "$1" == ls-remote ]] || exit 1; printf "%s\\trefs/heads/main\\n" "$TIP"; }\n' + guards[0];
        return spawnSync('/bin/bash', ['--noprofile', '--norc', '-e', '-c', script], {
            env: { GITHUB_SHA: candidate, TIP: tip }, stdio: 'ignore',
        }).status === 0;
    };
    ok(current('A', 'A')); // A can start migrating.
    ok(!current('A', 'B')); // A completes its write but cannot deploy.
    ok(current('C', 'C')); // C acquired the lock before queued B.
    ok(!current('B', 'C'));
    ok(!current('A', 'C')); // delayed dispatch or failed-job retry
    ok(!current('C', ''));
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
