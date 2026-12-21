import { ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const ci = workflow('ci.yml');
const job = name => ci.split(`\n  ${name}:\n`)[1]?.split(/^  [\w-]+:$/m)[0] ?? '';
const lock = group => `    concurrency:
      group: ${group}
      cancel-in-progress: false
      queue: max`;

test('neither a PR update nor another Dev writer can preempt a running copy', () => {
    ok(!/^concurrency:/m.test(ci) || /^  cancel-in-progress: false$/m.test(ci.split('\njobs:')[0]));
    const worker = job('verify-db');
    ok(worker.includes(lock('pwusage-shared-dev')));
    ok(!worker.includes('continue-on-error'));
    ok(worker.includes("github.event.pull_request.user.login != 'dependabot[bot]' &&"));
    ok(worker.includes('github.event.pull_request.head.repo.full_name == github.repository &&'));
    ok(worker.includes("outputs.migrations == 'true' || needs.check-db-changes.outputs.dev_copy == 'true'"));
    let previous = -1;
    for (const operation of ['check-dev-database-url.sh', 'assert-dev-database.sql',
        '--single-transaction', 'sanitize-dev-copy.sql', 'supabase migration up', 'copy-dev-archive-objects.ts']) {
        const index = worker.indexOf(operation);
        ok(index > previous, operation);
        previous = index;
    }
    ok(workflow('provision-cron.yml').includes(lock(
        "${{ inputs.target == 'dev' && 'pwusage-shared-dev' || 'provision-cron-production' }}")));
});

test('the required PR check rejects cancelled, failed or unexpectedly skipped copies', () => {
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
    ok(!preview.includes("'skipped'"));
});
