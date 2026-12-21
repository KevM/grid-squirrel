import { readFileSync } from 'node:fs';
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { pruneAfterUpload, pruneBackups, selectExpiredBackups, type StoredBackup } from './db-backup-retention';

const NOW = new Date('2026-10-15T12:00:00Z');
const backup = (pathname: string, hoursAgo: number): StoredBackup => ({
    pathname,
    url: `https://store.example/${pathname}`,
    uploadedAt: new Date(NOW.getTime() - hoursAgo * 3_600_000),
});
const daily = (n: number, hoursAgo: number) => backup(`db-backup/daily/backup-${n}.zip`, hoursAgo);

describe('selectExpiredBackups', () => {
    it('keeps the newest N backups in the folder and expires the rest', () => {
        const blobs = [daily(1, 72), daily(4, 1), daily(2, 48), daily(3, 24)];
        expect(selectExpiredBackups(blobs, 'db-backup/daily/', 2).map((b) => b.pathname))
            .toEqual(['db-backup/daily/backup-2.zip', 'db-backup/daily/backup-1.zip']);
    });

    it('also keeps the newest backup of each older week, up to keepWeekly weeks', () => {
        // 30 daily backups, one per day back from NOW (a Thursday).
        const blobs = Array.from({ length: 30 }, (_, i) => daily(i, i * 24));
        const kept = new Set(blobs.map((b) => b.pathname));
        for (const b of selectExpiredBackups(blobs, 'db-backup/daily/', 7, 2)) kept.delete(b.pathname);
        // The newest 7 (back to Friday 10-09), then Sunday 10-04 and Sunday 09-27,
        // the newest of the next two weeks that have no kept backup.
        expect([...kept]).toEqual([...Array.from({ length: 7 }, (_, i) => `db-backup/daily/backup-${i}.zip`),
            'db-backup/daily/backup-11.zip', 'db-backup/daily/backup-18.zip']);
    });

    it('expires nothing when the folder holds N or fewer backups', () => {
        expect(selectExpiredBackups([daily(1, 24), daily(2, 1)], 'db-backup/daily/', 2)).toEqual([]);
    });

    it('ignores legacy root backups, other kinds, nested paths and non-zip files', () => {
        const blobs = [
            daily(1, 1),
            backup('db-backup/backup-2026-10-02_00-00-00.zip', 500),
            backup('db-backup/weekly/backup-w.zip', 400),
            backup('db-backup/daily/nested/backup-x.zip', 300),
            backup('db-backup/daily/notes.txt', 200),
        ];
        expect(selectExpiredBackups(blobs, 'db-backup/daily/', 1)).toEqual([]);
    });
});

function listing(pages: StoredBackup[][]) {
    return vi.fn(async ({ cursor }: { cursor?: string; prefix?: string }) => {
        const index = cursor ? Number(cursor) : 0;
        const hasMore = index + 1 < pages.length;
        return { blobs: pages[index], hasMore, cursor: hasMore ? String(index + 1) : undefined };
    });
}

describe('pruneBackups', () => {
    const sixHours = 6 * 3_600_000;
    const atAge = (ms: number) => ({ ...daily(3, 0), uploadedAt: new Date(NOW.getTime() - ms) });

    it.each([
        ['future upload by one millisecond', NOW, atAge(-1)],
        ['invalid upload on the last page', NOW, atAge(NaN)],
        ['invalid reference clock', new Date(NaN), atAge(0)],
        ['one millisecond past the cutoff', NOW, atAge(sixHours + 1)],
    ] as const)('blocks pruning with %s', async (_, now, candidate) => {
        const deleteBlobs = vi.fn(async () => undefined);
        await expect(pruneBackups({
            kind: 'daily', token: 'fixture', now, keep: 1, keepWeekly: 0,
            listBlobs: listing([[daily(1, 48), daily(2, 24)], [candidate]]), deleteBlobs,
        })).rejects.toThrow(/timestamp|newest backup/);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('refuses a malformed later page even with a fresh backup on the first page', async () => {
        const deleteBlobs = vi.fn(async () => undefined);
        await expect(pruneBackups({
            kind: 'daily', token: 'fixture', now: NOW, keep: 1, keepWeekly: 0,
            listBlobs: listing([[daily(1, 1), daily(2, 24)], [atAge(NaN)]]), deleteBlobs,
        })).rejects.toThrow(/timestamp/);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it.each([NaN, Infinity, -1])('rejects an invalid freshness window of %s hours', async freshWithinHours => {
        const deleteBlobs = vi.fn(async () => undefined);
        await expect(pruneBackups({
            kind: 'daily', token: 'fixture', now: NOW, keep: 1, keepWeekly: 0, freshWithinHours,
            listBlobs: listing([[daily(1, 0), daily(2, 24)]]), deleteBlobs,
        })).rejects.toThrow(/freshness window/);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it.each([0, sixHours - 1, sixHours])('allows a valid newest age of %i ms', async age => {
        const deleteBlobs = vi.fn(async () => undefined);
        const expired = await pruneBackups({
            kind: 'daily', token: 'fixture', now: NOW, keep: 1, keepWeekly: 0,
            listBlobs: listing([[daily(1, 48), atAge(age)]]), deleteBlobs,
        });
        expect(expired.length).toBe(1);
        expect(expired[0] === daily(1, 48).pathname).toBe(true);
        expect(deleteBlobs.mock.calls.length).toBe(1);
    });

    it('reads every page of the listing before choosing what to delete', async () => {
        const listBlobs = listing([[daily(1, 300), daily(2, 200)], [daily(3, 100), daily(4, 1)]]);
        const deleteBlobs = vi.fn(async () => undefined);
        const deleted = await pruneBackups({ kind: 'daily', token: 't', now: NOW, keep: 2, keepWeekly: 0, listBlobs, deleteBlobs });
        expect(listBlobs).toHaveBeenCalledTimes(2);
        expect(listBlobs).toHaveBeenCalledWith(expect.objectContaining({ prefix: 'db-backup/daily/', token: 't' }));
        expect(deleted).toEqual(['db-backup/daily/backup-2.zip', 'db-backup/daily/backup-1.zip']);
        expect(deleteBlobs).toHaveBeenCalledWith(
            ['https://store.example/db-backup/daily/backup-2.zip', 'https://store.example/db-backup/daily/backup-1.zip'],
            { token: 't' },
        );
    });

    it('uses the kind\'s retention when no override is given', async () => {
        const blobs = Array.from({ length: 16 }, (_, i) => daily(i, i));
        const deleteBlobs = vi.fn(async () => undefined);
        const deleted = await pruneBackups({ kind: 'daily', token: 't', now: NOW, listBlobs: listing([blobs]), deleteBlobs });
        expect(deleted).toEqual(['db-backup/daily/backup-14.zip', 'db-backup/daily/backup-15.zip']);
    });

    it('keeps the daily kind\'s weekly copies by default', async () => {
        const blobs = Array.from({ length: 40 }, (_, i) => daily(i, i * 24));
        const deleteBlobs = vi.fn(async () => undefined);
        const deleted = await pruneBackups({ kind: 'daily', token: 't', now: NOW, listBlobs: listing([blobs]), deleteBlobs });
        // 14 newest plus the newest of each older week (there are only 4 older weeks here).
        expect(deleted).toHaveLength(40 - 14 - 4);
    });

    it('refuses to prune unless the newest backup is fresh, so a failed run never rotates out good ones', async () => {
        const deleteBlobs = vi.fn(async () => undefined);
        await expect(pruneBackups({
            kind: 'daily', token: 't', now: NOW, keep: 1,
            listBlobs: listing([[daily(1, 60), daily(2, 30)]]), deleteBlobs,
        })).rejects.toThrow('newest backup');
        expect(deleteBlobs).not.toHaveBeenCalled();
    });

    it('refuses an empty folder', async () => {
        const deleteBlobs = vi.fn(async () => undefined);
        await expect(pruneBackups({ kind: 'pre-migration', token: 't', now: NOW, listBlobs: listing([[]]), deleteBlobs }))
            .rejects.toThrow('No backups');
        expect(deleteBlobs).not.toHaveBeenCalled();
    });

    it('rejects a missing token or a retention below one', async () => {
        const deleteBlobs = vi.fn(async () => undefined);
        const listBlobs = listing([[daily(1, 1)]]);
        await expect(pruneBackups({ kind: 'daily', token: undefined, now: NOW, listBlobs, deleteBlobs }))
            .rejects.toThrow('BACKUP_BLOB_READ_WRITE_TOKEN');
        await expect(pruneBackups({ kind: 'daily', token: 't', now: NOW, keep: 0, listBlobs, deleteBlobs }))
            .rejects.toThrow('at least one');
        expect(deleteBlobs).not.toHaveBeenCalled();
    });

    it('deletes nothing when listing fails part way', async () => {
        const deleteBlobs = vi.fn(async () => undefined);
        const listBlobs = vi.fn()
            .mockResolvedValueOnce({ blobs: [daily(1, 1)], hasMore: true, cursor: '1' })
            .mockRejectedValueOnce(new Error('Storage unavailable'));
        await expect(pruneBackups({ kind: 'daily', token: 't', now: NOW, keep: 1, listBlobs, deleteBlobs }))
            .rejects.toThrow('Backup listing failed');
        expect(deleteBlobs).not.toHaveBeenCalled();
    });
});

describe('workflow retention', () => {
    const options = {
        kind: 'daily', token: 'fixture', now: NOW, keep: 1, keepWeekly: 0,
        expectedFilename: 'backup-3.zip', wait: async () => undefined,
    };

    it('reads the clock after each listing and deletes only once the upload is no longer in the future', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(NOW);
            const upload = { ...daily(3, 0), uploadedAt: new Date(NOW.getTime() + 2500) };
            const listBlobs = vi.fn(async () => {
                // The second listing starts at +2s and finishes at +2.5s.
                if (Date.now() > NOW.getTime()) vi.setSystemTime(upload.uploadedAt);
                return { blobs: [upload, daily(2, 1)], hasMore: false };
            });
            const deleteBlobs = vi.fn();
            await pruneAfterUpload({
                ...options, now: undefined, listBlobs, deleteBlobs,
                wait: async ms => {
                    expect(deleteBlobs.mock.calls.length).toBe(0);
                    vi.setSystemTime(Date.now() + ms);
                },
            });
            expect(listBlobs.mock.calls.length).toBe(2);
            expect(deleteBlobs.mock.calls.length).toBe(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('rejects an empty upload filename before listing or waiting', async () => {
        const listBlobs = vi.fn();
        const wait = vi.fn();
        await expect(pruneAfterUpload({ ...options, expectedFilename: '', listBlobs, wait }))
            .rejects.toThrow('Missing upload filename');
        expect(listBlobs.mock.calls.length + wait.mock.calls.length).toBe(0);
    });

    it('restarts listing after a failed page and waits for this upload, even with another fresh ZIP', async () => {
        const listBlobs = vi.fn()
            .mockResolvedValueOnce({ blobs: [daily(9, 50)], hasMore: true, cursor: 'next' })
            .mockRejectedValueOnce(new Error('listing unavailable'))
            .mockResolvedValueOnce({ blobs: [daily(2, 1), daily(1, 48)], hasMore: false })
            .mockResolvedValueOnce({ blobs: [daily(3, 0), daily(2, 1)], hasMore: false });
        const deleted = await pruneAfterUpload({ ...options, listBlobs, deleteBlobs: async () => undefined });
        expect(deleted.length === 1 && deleted[0] === daily(2, 1).pathname).toBe(true);
        expect(listBlobs.mock.calls.length).toBe(4);
    });

    it('stops after three missing listings without deleting', async () => {
        const listBlobs = listing([[daily(1, 1), daily(2, 2)]]);
        const deleteBlobs = vi.fn();
        await expect(pruneAfterUpload({ ...options, listBlobs, deleteBlobs })).rejects.toThrow('upload not visible');
        expect(listBlobs.mock.calls.length).toBe(3);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('rechecks future timestamps without relaxing the cutoff', async () => {
        const waits: number[] = [];
        const deleteBlobs = vi.fn();
        const listBlobs = listing([[daily(3, -1), daily(2, 1)]]);
        await expect(pruneAfterUpload({
            ...options, listBlobs, deleteBlobs, wait: async ms => { waits.push(ms); },
        })).rejects.toThrow('future backup timestamp');
        expect(waits).toEqual([2000, 5000]);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('fails closed if pagination cycles', async () => {
        const listBlobs = vi.fn(async () => ({ blobs: [daily(3, 0)], hasMore: true, cursor: 'same' }));
        const deleteBlobs = vi.fn();
        await expect(pruneAfterUpload({ ...options, listBlobs, deleteBlobs })).rejects.toThrow('Incomplete');
        expect(listBlobs.mock.calls.length).toBe(6);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('sends only one SDK delete request on a retryable failure in the pruning step', async () => {
        const workflow = readFileSync(new URL('../../../.github/workflows/db-backup.yml', import.meta.url), 'utf8');
        const step = workflow.split('      - name: ').find(part => part.includes('run: npx tsx scripts/db-backup-retention.ts'));
        const retries = step?.match(/^          VERCEL_BLOB_RETRIES: '(\d+)'$/m)?.[1];
        // Bound a missing configuration to one retry so a regression fails quickly.
        vi.stubEnv('VERCEL_BLOB_RETRIES', retries === '0' ? '0' : '1');
        const previous = getGlobalDispatcher();
        const agent = new MockAgent();
        agent.disableNetConnect();
        const origin = 'https://backup.invalid';
        vi.stubEnv('VERCEL_BLOB_API_URL', origin);
        let requests = 0;
        agent.get(origin).intercept({ method: 'POST', path: '/delete' }).reply(() => {
            requests++;
            return { statusCode: 503, data: { error: { code: 'service_unavailable' } } };
        }).persist();
        setGlobalDispatcher(agent);
        try {
            await expect(pruneAfterUpload({ ...options, listBlobs: listing([[daily(3, 0), daily(2, 1)]]) }))
                .rejects.toThrow(/^Backup deletion failed$/);
            expect(requests).toBe(1);
            expect(retries === '0').toBe(true);
        } finally {
            setGlobalDispatcher(previous);
            vi.unstubAllEnvs();
            await agent.close();
        }
    });

    it('never retries an ambiguous deletion or exposes its error', async () => {
        const deleteBlobs = vi.fn(async () => { throw new Error('provider detail'); });
        await expect(pruneAfterUpload({ ...options, listBlobs: listing([[daily(3, 0), daily(2, 1)]]), deleteBlobs }))
            .rejects.toThrow(/^Backup deletion failed$/);
        expect(deleteBlobs.mock.calls.length).toBe(1);
    });
});

describe('verified recovery age limit', () => {
    const expectedFilename = 'backup-daily-2026-10-15_11-55-00.zip';
    const current = backup('db-backup/daily/' + expectedFilename, 0);
    const old = [
        'daily/backup-daily-', 'pre-migration/backup-pre-migration-', 'weekly/backup-weekly-', 'backup-',
    ].map(prefix => backup('db-backup/' + prefix + '2026-07-17_12-00-00.zip', 1));
    const options = {
        kind: 'daily', now: NOW, expectedFilename, recoveryVerified: true, token: 'fixture',
    };

    it('sweeps sparse and reuploaded copies across all pages three days before the ceiling', async () => {
        const due = backup('db-backup/backup-2026-07-20_12-00-00.zip', 24);
        const retained = [
            backup('db-backup/backup-2026-07-20_12-00-01.zip', 24),
            backup('db-backup/weekly/nested/backup-weekly-2026-01-01_00-00-00.zip', 24),
            backup('db-backup/daily/notes.zip', 24),
        ];
        const listBlobs = listing([[current, ...retained], [...old, due]]);
        const removed: string[] = [];
        await pruneBackups({ ...options, listBlobs, deleteBlobs: async urls => { removed.push(...urls); } });
        expect(listBlobs.mock.calls.every(([request]) => request.prefix === 'db-backup/')).toBe(true);
        expect(removed.length).toBe(5);
        expect([...old, due].every(blob => removed.includes(blob.url))).toBe(true);
    });

    it('survives a missed run and a delayed next sweep without reaching day 90', async () => {
        const copy = backup('db-backup/backup-2026-07-20_12-01-00.zip', 24);
        const deleted = await pruneBackups({ ...options, listBlobs: listing([[current, copy]]), deleteBlobs: async () => {} });
        expect(deleted.length).toBe(0);
        const delayed = new Date('2026-10-17T12:05:00Z');
        const name = 'backup-daily-2026-10-17_12-00-00.zip';
        const fresh = { ...backup('db-backup/daily/' + name, 0), uploadedAt: delayed };
        const next = await pruneBackups({ ...options, now: delayed, expectedFilename: name,
            listBlobs: listing([[fresh, copy]]), deleteBlobs: async () => {} });
        expect(next.length === 1 && next[0] === copy.pathname).toBe(true);
    });

    it('flags legacy SQL dumps for inventory without deleting them', async () => {
        const legacy = backup('db-backup/backup-2026-03-05_09-30-00.sql', 24);
        const deleteBlobs = vi.fn();
        await expect(pruneBackups({ ...options, deleteBlobs,
            listBlobs: listing([[current, ...old, legacy]]) })).rejects.toThrow(/legacy SQL/i);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('still rotates by count without allocating a slot to an old reupload', async () => {
        const recent = backup('db-backup/daily/backup-daily-2026-10-14_10-00-00.zip', 25);
        const excess = backup('db-backup/daily/backup-daily-2026-10-13_10-00-00.zip', 49);
        const deleted = await pruneBackups({ ...options, keep: 2, keepWeekly: 0,
            listBlobs: listing([[current, old[0], recent, excess]]), deleteBlobs: async () => {} });
        expect(deleted.length === 2 && deleted.includes(excess.pathname) && deleted.includes(old[0].pathname)).toBe(true);
    });

    it('leaves age-only candidates alone until recovery is confirmed', async () => {
        const deleteBlobs = vi.fn();
        await pruneBackups({ ...options, recoveryVerified: false, listBlobs: listing([[current, ...old]]), deleteBlobs });
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('limits migration runs to migration copies', async () => {
        const name = 'backup-pre-migration-2026-10-15_11-55-00.zip';
        const deleted = await pruneBackups({ ...options, kind: 'pre-migration', expectedFilename: name,
            listBlobs: listing([[backup('db-backup/pre-migration/' + name, 0), ...old]]), deleteBlobs: async () => {} });
        expect(deleted.length === 1 && deleted[0] === old[1].pathname).toBe(true);
    });

    it.each(['2026-02-30_00-00-00', '2026-10-16_00-00-00', 'unknown'])('blocks the entire batch for %s', async stamp => {
        const deleteBlobs = vi.fn();
        await expect(pruneBackups({ ...options, deleteBlobs,
            listBlobs: listing([[current, ...old], [backup('db-backup/backup-' + stamp + '.zip', 0)]]) }))
            .rejects.toThrow(/timestamp/);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });

    it('rejects an old dump even when just uploaded alongside another fresh backup', async () => {
        const deleteBlobs = vi.fn();
        await expect(pruneBackups({ ...options, expectedFilename: old[0].pathname.split('/').pop(),
            listBlobs: listing([[current, ...old]]), deleteBlobs })).rejects.toThrow(/Fresh current/);
        expect(deleteBlobs.mock.calls.length).toBe(0);
    });
});
