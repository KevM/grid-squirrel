import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const WORKFLOWS = '../../.github/workflows';
const DEV_ONLY_SCRIPTS = ['assert-dev-database.sql', 'sanitize-dev-copy.sql', 'check-dev-database-url.sh', 'copy-dev-archive-objects.ts'];
// Splits a workflow into top-level jobs, and a job into its steps. Indentation
// follows the repo's workflows: jobs at two spaces, steps at six.
function jobs(workflow: string): Record<string, string> {
    const body = workflow.split(/^jobs:\s*$/m)[1] ?? '';
    const result: Record<string, string> = {};
    for (const chunk of body.split(/^(?=  [\w-]+:\s*$)/m)) {
        const name = chunk.match(/^  ([\w-]+):\s*$/m)?.[1];
        if (name) result[name] = chunk;
    }
    return result;
}
const workflowFiles = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
const ci = readFileSync(join(WORKFLOWS, 'ci.yml'), 'utf8');
const verifyDb = jobs(ci)['verify-db'];

describe('dev-only database scripts stay away from prod', () => {
    it('no migration mentions the dev marker schema', () => {
        for (const dir of ['db-migrations', 'supabase/migrations']) {
            if (!existsSync(dir)) continue;
            for (const file of readdirSync(dir)) {
                expect(readFileSync(join(dir, file), 'utf8'), `${dir}/${file}`).not.toMatch(/pwusage_env/i);
            }
        }
    });

    it('no workflow directly runs retired shared database or archive steps', () => {
        for (const file of workflowFiles) {
            for (const [name, job] of Object.entries(jobs(readFileSync(join(WORKFLOWS, file), 'utf8')))) {
                for (const script of DEV_ONLY_SCRIPTS) expect(job.includes(script), `${file} job ${name}`).toBe(false);
            }
        }
    });


    it('gates migration and copy-policy changes on isolated replay', () => {
        const filter = jobs(ci)['check-db-changes'];
        for (const path of ['scripts/*-dev-*', 'scripts/dev-copy-policy/**', 'scripts/assert-migration-copy.sql',
            'db-migrations/**', 'supabase/migrations/**']) {
            expect(filter.includes(`cmd/next-app/${path}`)).toBe(true);
        }
        expect(verifyDb.includes('bash scripts/test-dev-migrations.sh')).toBe(true);
        expect(verifyDb.includes('scripts/dev-copy-policy/checks.mts')).toBe(true);
        expect(verifyDb.includes('bash scripts/dev-copy-policy/check-scrub.sh')).toBe(true);
        expect(/secrets\.|DATABASE_URL|db dump|R2_|DROP SCHEMA/i.test(verifyDb)).toBe(false);
        const production = jobs(readFileSync(join(WORKFLOWS, 'production.yml'), 'utf8'));
        for (const name of ['inventory', 'backup', 'migrate', 'deploy']) {
            expect(production[name].includes('outputs.dev_copy')).toBe(false);
        }
    });

    it('also excludes managed Supabase tables from backup data', () => {
        const script = readFileSync('scripts/dump-db-backup.sh', 'utf8');
        const dumps = script.split('\n').filter((line) => line.trimStart().startsWith('supabase db dump') && line.includes('--data-only'));
        expect(dumps).toHaveLength(1);
        for (const dump of dumps) expect(dump).toMatch(/--schema public(?:\s|$)/);
    });


    it('runs the isolated PostgreSQL tests for these scripts in CI', () => {
        expect(jobs(ci)['postgres-tests']).toContain('npm run test:dev-copy:postgres');
        expect(jobs(ci).test).toMatch(/needs: \[[^\]]*postgres-tests/);
    });
});

describe('check-dev-database-url.sh', () => {
    const pooler = (ref: string, password = 'pw') => `postgresql://postgres.${ref}:${password}@aws-0-us-west-1.pooler.supabase.com:6543/postgres`;
    const direct = (ref: string, password = 'pw') => `postgresql://postgres:${password}@db.${ref}.supabase.co:5432/postgres`;

    async function check(env: Record<string, string>) {
        const base = { ...process.env };
        delete base.DATABASE_URL;
        delete base.DEV_DATABASE_URL;
        try {
            const result = await run('bash', ['scripts/check-dev-database-url.sh'], { env: { ...base, ...env } });
            return { code: 0, out: result.stdout + result.stderr };
        } catch (error) {
            const failed = error as { code: number; stdout: string; stderr: string };
            return { code: failed.code, out: failed.stdout + failed.stderr };
        }
    }

    it('passes when dev and prod are different projects', async () => {
        const result = await check({ DATABASE_URL: pooler('prodref111'), DEV_DATABASE_URL: pooler('devref2222') });
        expect(result.code, result.out).toBe(0);
    });

    it.each([
        ['pooler', 'pooler', pooler('sameref333', 'a'), pooler('sameref333', 'b')],
        ['pooler', 'direct', pooler('sameref333'), direct('sameref333')],
        ['direct', 'pooler', direct('sameref333'), pooler('sameref333')],
    ])('refuses when prod (%s) and dev (%s) are the same project', async (_p, _d, prod, dev) => {
        const result = await check({ DATABASE_URL: prod, DEV_DATABASE_URL: dev });
        expect(result.code).not.toBe(0);
        expect(result.out).toContain('same Supabase project');
    });

    it.each([
        ['dev is missing', { DATABASE_URL: pooler('prodref111') }],
        ['prod is missing', { DEV_DATABASE_URL: pooler('devref2222') }],
        ['dev has no project ref', { DATABASE_URL: pooler('prodref111'), DEV_DATABASE_URL: 'postgresql://postgres:pw@localhost:5432/postgres' }],
        ['the URLs are identical', { DATABASE_URL: 'postgresql://u:p@h/db', DEV_DATABASE_URL: 'postgresql://u:p@h/db' }],
    ])('fails closed when %s', async (_label, env) => {
        expect((await check(env)).code).not.toBe(0);
    });

    it('never prints either URL', async () => {
        const prod = pooler('sameref333', 'prod-secret');
        const dev = direct('sameref333', 'dev-secret');
        const results = [await check({ DATABASE_URL: prod, DEV_DATABASE_URL: dev }),
            await check({ DATABASE_URL: pooler('prodref111', 'prod-secret'), DEV_DATABASE_URL: pooler('devref2222', 'dev-secret') })];
        for (const { out } of results) {
            expect(out).not.toContain('secret');
            expect(out).not.toContain('sameref333');
            expect(out).not.toContain('prodref111');
        }
    });
});
