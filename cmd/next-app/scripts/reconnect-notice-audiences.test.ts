import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ get: vi.fn(), query: vi.fn(), fill: vi.fn(), unsubscribed: vi.fn(), release: vi.fn(), end: vi.fn() }));
vi.mock('./bootstrap-env', () => ({}));
vi.mock('@vercel/blob', () => ({ get: fake.get }));
vi.mock('../src/lib/db', () => ({ pool: {
    connect: async () => ({ query: fake.query, release: fake.release, on: () => {} }),
    end: fake.end, on: () => {}, removeAllListeners: () => {},
} }));
vi.mock('../src/lib/email/reconnect-audiences', async original => ({
    ...await original<typeof import('../src/lib/email/reconnect-audiences')>(),
    audienceContacts: () => ({ unsubscribed: fake.unsubscribed, fillSegments: fake.fill }),
}));

const data = [
    'COPY "public"."User" ("id") FROM stdin;', 'a', 'b', '\\.',
    'COPY "public"."TrmnlInstallation" ("uuid", "installed_by_user_id") FROM stdin;', 'device\ta', '\\.', '',
].join('\n');
const argv = process.argv;
let dir: string;
let output: string[];

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'audience-test-'));
    mkdirSync(join(dir, 'tmp'));
    writeFileSync(join(dir, 'data.sql'), data);
    execFileSync('zip', ['-q', '-j', join(dir, 'backup.zip'), join(dir, 'data.sql')]);
    vi.stubEnv('TMPDIR', join(dir, 'tmp'));
    for (const name of ['DATABASE_URL', 'BACKUP_BLOB_READ_WRITE_TOKEN', 'RESEND_FULL_ACCESS_KEY']) vi.stubEnv(name, 'test');
    output = [];
    for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockImplementation(line => { output.push(line); });
    fake.get.mockImplementation(async () => ({ statusCode: 200, stream: new Response(readFileSync(join(dir, 'backup.zip'))).body }));
    fake.unsubscribed.mockResolvedValue(new Set());
    fake.fill.mockResolvedValue({
        trmnl: { added: 1, removed: 0, kept: 0, failed: 0 }, other: { added: 0, removed: 0, kept: 0, failed: 1 },
    });
    fake.query.mockResolvedValue({ rows: [
        { account_id: 'a', address: 'a@example.com', exclusion: null }, { account_id: 'b', address: 'b@example.com', exclusion: null },
    ] });
});

afterEach(() => {
    process.argv = argv;
    process.exitCode = undefined;
    rmSync(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

async function run(...args: string[]) {
    process.argv = ['node', 'script', ...args];
    vi.resetModules();
    await (await import('./reconnect-notice-audiences')).finished;
    expect(output.join('\n')).not.toMatch(/@|device/);
    expect(readdirSync(join(dir, 'tmp'))).toEqual([]);
    return process.exitCode;
}

it('only counts by default, and removes the backup', async () => {
    expect(await run()).toBe(0);
    expect(output).toEqual([
        'retired=2 returned=0 left=0 no_address=0 unsubscribed=0', 'trmnl: recipients=1', 'other: recipients=1',
        'Dry run. Nothing was uploaded or sent.',
    ]);
    expect(fake.query.mock.calls[0]).toEqual(['BEGIN READ ONLY']);
    expect(fake.fill).not.toHaveBeenCalled();
});

it('uploads only the approved counts, and fails when a contact did', async () => {
    expect(await run('upload')).toBe(1);
    expect(fake.fill).not.toHaveBeenCalled();
    vi.stubEnv('APPROVED_TRMNL', '1');
    vi.stubEnv('APPROVED_OTHER', '1');
    expect(await run('upload')).toBe(1);
    expect(fake.fill).toHaveBeenCalledExactlyOnceWith({ trmnl: ['a@example.com'], other: ['b@example.com'] });
    expect(fake.end.mock.invocationCallOrder.at(-1)).toBeLessThan(fake.fill.mock.invocationCallOrder[0]);
    expect(output).toContain('other: added=0 removed=0 kept=0 failed=1');
});

it('hides unexpected error messages and stops without the backup', async () => {
    fake.query.mockRejectedValueOnce(new TypeError('a@example.com'));
    expect(await run()).toBe(1);
    expect(output).toEqual(['::error::reconnect-notice-audiences: TypeError']);
    fake.get.mockResolvedValueOnce(null);
    expect(await run()).toBe(1);
    expect(output.at(-1)).toContain('The backup from before the cutover is unavailable');
    writeFileSync(join(dir, 'backup.zip'), 'not a zip');
    expect(await run()).toBe(1);
    expect(output.at(-1)).toMatch(/backup/);
    expect(await run('send')).toBe(1);
});
