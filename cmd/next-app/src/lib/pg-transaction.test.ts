import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { withTransaction } from './pg-transaction';

it.each([false, true])('preserves a failed commit and discards only after rollback failure (%s)', async fails => {
    const failure = new Error('commit failed');
    const release = vi.fn();
    const query = vi.fn(async (sql: string) => {
        if (sql === 'COMMIT') throw failure;
        if (fails && sql === 'ROLLBACK') throw new Error('rollback failed');
    });
    const db = { connect: async () => ({ query, release }) } as unknown as Pool;
    await expect(withTransaction(db, async () => 42)).rejects.toBe(failure);
    expect(query.mock.calls.flat()).toEqual(['BEGIN', 'COMMIT', 'ROLLBACK']);
    expect(release).toHaveBeenCalledExactlyOnceWith(fails);
});
