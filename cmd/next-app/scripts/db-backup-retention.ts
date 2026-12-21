import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { del, list } from '@vercel/blob';
import { backupKind } from './db-backup-kinds';

class PruneFailure extends Error {
    constructor(message: string, readonly retryable = false) {
        super(message);
    }
}

export type StoredBackup = { pathname: string; url: string; uploadedAt: Date };
type ListPage = { blobs: StoredBackup[]; hasMore: boolean; cursor?: string };
type ListBlobs = (options: { prefix: string; token: string; cursor?: string }) => Promise<ListPage>;
type DeleteBlobs = (urls: string[], options: { token: string }) => Promise<void>;

/**
 * Backups directly inside `folder` past retention: everything after the newest
 * `keep`, except the newest backup of each of the next `keepWeekly` older UTC
 * weeks (Monday to Sunday) that has none among the kept ones.
 */
export function selectExpiredBackups(blobs: StoredBackup[], folder: string, keep: number, keepWeekly = 0): StoredBackup[] {
    const backups = backupsIn(blobs, folder);
    const weeks = new Set(backups.slice(0, keep).map(utcWeek));
    const expired: StoredBackup[] = [];
    let weeklyKept = 0;
    for (const backup of backups.slice(keep)) {
        const week = utcWeek(backup);
        if (weeklyKept < keepWeekly && !weeks.has(week)) {
            weeks.add(week);
            weeklyKept += 1;
        } else {
            expired.push(backup);
        }
    }
    return expired;
}

/** The UTC Monday that starts the backup's week, as YYYY-MM-DD. */
function utcWeek(backup: StoredBackup): string {
    const day = new Date(backup.uploadedAt);
    day.setUTCHours(0, 0, 0, 0);
    day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
    return day.toISOString().slice(0, 10);
}

function backupsIn(blobs: StoredBackup[], folder: string, nowMs?: number): StoredBackup[] {
    const candidates = blobs
        .filter((blob) => blob.pathname.startsWith(folder)
            && !blob.pathname.slice(folder.length).includes('/')
            && blob.pathname.endsWith('.zip'));

    // A malformed date can make the sort order unreliable even on a later page.
    if (nowMs !== undefined) {
        for (const backup of candidates) {
            const uploaded = backup.uploadedAt.getTime();
            if (!Number.isFinite(uploaded) || uploaded > nowMs) {
                throw new PruneFailure('Invalid or future backup timestamp', true);
            }
        }
    }
    return candidates.sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime() || b.pathname.localeCompare(a.pathname));
}

// Reserve three daily intervals before the 90-day ceiling, including for kinds
// that can go months without an upload. Re-uploading a ZIP cannot reset its age.
const EXPIRY_MS = 87 * 86_400_000;
const backupPrefixes = [
    'db-backup/daily/backup-daily-',
    'db-backup/pre-migration/backup-pre-migration-',
    'db-backup/weekly/backup-weekly-',
    'db-backup/backup-',
];

function creationTime(blob: StoredBackup, now: number): number | undefined {
    const prefix = backupPrefixes.find(value => blob.pathname.startsWith(value));
    if (!prefix) return;
    const name = blob.pathname.slice(prefix.length);
    if (name.includes('/')) return;
    if (name.endsWith('.sql')) throw new PruneFailure('Legacy SQL backup requires inventory before pruning');
    if (!name.endsWith('.zip')) return;
    const match = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})\.zip$/.exec(name);
    if (!match) throw new PruneFailure('Unknown backup timestamp format');
    const iso = `${match[1]}T${match[2]}:${match[3]}:${match[4]}.000Z`;
    const created = Date.parse(iso);
    const uploaded = blob.uploadedAt.getTime();
    if (!Number.isFinite(created) || new Date(created).toISOString() !== iso
        || !Number.isFinite(uploaded) || created > uploaded || uploaded > now) {
        throw new PruneFailure('Invalid or future backup timestamp', true);
    }
    return created;
}

/**
 * Deletes a kind's backups beyond its retention. It refuses to delete anything
 * unless the folder's newest backup is fresh: the workflow only prunes after
 * this run's upload, and the check makes that ordering hold even if the
 * workflow is edited, so a failing dump can never rotate out good backups.
 */
export async function pruneBackups(options: {
    kind: string;
    token: string | undefined;
    now?: Date;
    expectedFilename?: string;
    recoveryVerified?: boolean;
    keep?: number;
    keepWeekly?: number;
    freshWithinHours?: number;
    listBlobs?: ListBlobs;
    deleteBlobs?: DeleteBlobs;
}): Promise<string[]> {
    const config = backupKind(options.kind);
    const keep = options.keep ?? config.keep;
    const keepWeekly = options.keepWeekly ?? config.keepWeekly ?? 0;
    const token = options.token;
    if (!token) throw new Error('BACKUP_BLOB_READ_WRITE_TOKEN is required to prune backups');
    if (!Number.isInteger(keep) || keep < 1) throw new Error('Retention must keep at least one backup');
    const listBlobs: ListBlobs = options.listBlobs ?? ((listOptions) => list(listOptions));
    const deleteBlobs: DeleteBlobs = options.deleteBlobs ?? ((urls, deleteOptions) => del(urls, deleteOptions));
    const reference = options.now?.getTime();
    const freshWithinHours = options.freshWithinHours ?? 6;

    if ((reference !== undefined && !Number.isFinite(reference)) || !Number.isFinite(freshWithinHours) || freshWithinHours < 0) {
        throw new Error('Invalid reference timestamp or freshness window; refusing to prune');
    }

    const prefix = options.recoveryVerified && options.kind === 'daily' ? 'db-backup/' : config.folder;
    const blobs: StoredBackup[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    while (true) {
        let page: ListPage;
        try {
            page = await listBlobs({ prefix, token, cursor });
        } catch {
            throw new PruneFailure('Backup listing failed', true);
        }
        blobs.push(...page.blobs);
        if (!page.hasMore) break;
        if (!page.cursor || seen.has(page.cursor)) throw new PruneFailure('Incomplete backup listing', true);
        cursor = page.cursor;
        seen.add(cursor);
    }

    // A concurrent upload may have landed while the listing was in progress.
    const nowMs = reference ?? Date.now();
    if (!Number.isFinite(nowMs)) throw new PruneFailure('Invalid reference clock');
    const aged: StoredBackup[] = [];
    let candidates = blobs;
    if (options.recoveryVerified) {
        candidates = [];
        let currentIsFresh = false;
        for (const blob of blobs) {
            if (!blob.pathname.startsWith(prefix)) continue;
            const created = creationTime(blob, nowMs);
            if (created === undefined) continue;
            const age = nowMs - created;
            if (blob.pathname === config.folder + options.expectedFilename && age <= freshWithinHours * 3_600_000) {
                currentIsFresh = true;
            }
            if (age >= EXPIRY_MS) aged.push(blob);
            else candidates.push(blob);
        }
        if (!currentIsFresh) throw new PruneFailure('Fresh current backup required for age pruning', true);
    }
    const backups = backupsIn(candidates, config.folder, nowMs);
    if (options.expectedFilename !== undefined
        && !backups.some(blob => blob.pathname === config.folder + options.expectedFilename)) {
        throw new PruneFailure('Current upload not visible', true);
    }
    if (backups.length === 0) throw new PruneFailure('No backups found', true);
    const newestAgeHours = (nowMs - backups[0].uploadedAt.getTime()) / 3_600_000;
    if (newestAgeHours > freshWithinHours) {
        throw new PruneFailure('The newest backup is stale', true);
    }

    const expired = [...aged, ...selectExpiredBackups(backups, config.folder, keep, keepWeekly)];
    if (expired.length > 0) {
        try {
            await deleteBlobs(expired.map((blob) => blob.url), { token });
        } catch {
            throw new PruneFailure('Backup deletion failed');
        }
    }
    return expired.map((blob) => blob.pathname);
}

// Retry only read-side failures. Each attempt rebuilds the entire listing and
// applies the same strict timestamp checks before it can issue a deletion.
export async function pruneAfterUpload(options: Parameters<typeof pruneBackups>[0] & {
    expectedFilename: string;
    wait?: (ms: number) => Promise<void>;
}): Promise<string[]> {
    if (!options.expectedFilename) throw new PruneFailure('Missing upload filename');
    const wait = options.wait ?? delay;
    for (let attempt = 0; ; attempt++) {
        try {
            return await pruneBackups(options);
        } catch (error) {
            if (!(error instanceof PruneFailure) || !error.retryable || attempt >= 2) throw error;
            await wait(attempt === 0 ? 2000 : 5000);
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const recoveryVerified = process.env.BACKUP_RECOVERY_VERIFIED === 'true';
    if (!recoveryVerified) console.warn('::warning::Backup age enforcement awaits recovery verification. Count limits only.');
    pruneAfterUpload({
        recoveryVerified,
        kind: process.argv[2] ?? '',
        token: process.env.BACKUP_BLOB_READ_WRITE_TOKEN,
        expectedFilename: process.argv[3] ?? '',
    })
        .then((deleted) => {
            console.log(`Expired backups removed: ${deleted.length}`);
        })
        .catch((error: unknown) => {
            console.error('Backup pruning failed:', error instanceof PruneFailure ? error.message : 'Unexpected failure');
            process.exitCode = 1;
        });
}
