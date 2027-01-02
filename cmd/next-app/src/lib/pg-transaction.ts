import type { Pool, PoolClient } from 'pg';

/**
 * Supabase's postgresql.conf sets extra_float_digits=0, so text-format float8 reads
 * round to 15 significant digits (7631.409423828125 -> 7631.40942382812). Supavisor
 * drops startup `options` and transaction pooling hands each transaction any backend,
 * so a session-level SET cannot be relied on. SET LOCAL is transaction-scoped and
 * therefore safe under the pooler; 3 makes Postgres emit round-trip-exact doubles.
 */
export const FULL_FLOAT_PRECISION = 'SET LOCAL extra_float_digits = 3';

/** BEGIN (with optional mode) plus full float precision, in one round trip. */
export async function beginTransaction(client: Pick<PoolClient, 'query'>, mode = ''): Promise<void> {
    await client.query(`BEGIN${mode ? ` ${mode}` : ''}; ${FULL_FLOAT_PRECISION}`);
}

/** Preserve the original transaction error. A failed rollback means the pool must discard this client. */
export async function tryRollback(client: Pick<PoolClient, 'query'>): Promise<boolean> {
    try {
        await client.query('ROLLBACK');
        return true;
    } catch {
        return false;
    }
}

/** For ordinary writes. Precision-sensitive reads use beginTransaction instead. */
export async function withTransaction<T>(
    pool: Pick<Pool, 'connect'>,
    work: (client: PoolClient) => Promise<T>,
    begin: 'BEGIN' | 'BEGIN ISOLATION LEVEL READ COMMITTED' = 'BEGIN',
): Promise<T> {
    const client = await pool.connect();
    let discard = false;
    try {
        await client.query(begin);
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        discard = !await tryRollback(client);
        throw error;
    } finally {
        client.release(discard);
    }
}
