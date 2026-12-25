import { equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ci = readFileSync(new URL('ci.yml', import.meta.url), 'utf8');
const filter = /--arg url "\$PR_URL" \\\n\s+'([^']+)' > discord_payload\.json/.exec(ci)?.[1];

function fields(commit, body) {
    const args = { repo: 'r', branch: 'main', actor: 'a', commit, body, img: '', url: 'https://example.com' };
    const run = spawnSync('jq', ['-n', ...Object.entries(args).flatMap(([k, v]) => ['--arg', k, v]), filter], { encoding: 'utf8' });
    equal(run.status, 0, run.stderr);
    return Object.fromEntries(JSON.parse(run.stdout).embeds[0].fields.map(f => [f.name, f.value]));
}

// Discord rejects the whole message when a field value passes 1,024 characters.
test('long merge messages and PR descriptions fit in Discord fields', () => {
    ok(filter, 'payload filter found in ci.yml');
    const long = fields('c'.repeat(5000), 'b'.repeat(5000));
    ok(long.Commit.length <= 1024);
    ok(long.Description.length <= 1024);
});

test('short and empty values are kept readable', () => {
    equal(fields('fix: a bug', 'Details').Commit, 'fix: a bug');
    equal(fields('', '').Commit, 'N/A');
    equal(fields('', '').Description, 'No description provided.');
});
