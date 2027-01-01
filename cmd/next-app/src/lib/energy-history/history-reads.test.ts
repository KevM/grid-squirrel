import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { HistoryReads } from './history-reads';

it.each([false, true])('keeps the read error and discards the connection only if rollback fails (%s)', async rollbackFails => {
    const failure = new Error('read failed');
    const release = vi.fn();
    const query = vi.fn(async (sql: string) => {
        if (sql.startsWith('SELECT')) throw failure;
        if (sql === 'ROLLBACK' && rollbackFails) throw new Error('rollback failed');
    });
    const pool = { connect: async () => ({ query, release }) } as unknown as Pool;
    const reads = new HistoryReads(pool, null);

    await expect(reads.readSnapshot('site', new Date(0), new Date(1))).rejects.toBe(failure);
    expect(query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalledExactlyOnceWith(rollbackFails);
});

it('commits and releases the connection before resolving payloads', async () => {
    const events: string[] = [];
    const pool = {
        connect: async () => ({
            query: async (sql: string) => {
                if (sql === 'COMMIT') events.push('commit');
                return { rows: [] };
            },
            release: () => events.push('release'),
        }),
    } as unknown as Pool;
    class ObservedReads extends HistoryReads {
        protected override async withPayloads() {
            events.push('resolve');
            return [];
        }
    }
    const reads = new ObservedReads(pool, null);
    await expect(reads.readSnapshot('site', new Date(0), new Date(1))).resolves.toEqual({ days: [] });
    expect(events).toEqual(['commit', 'release', 'resolve']);
});
