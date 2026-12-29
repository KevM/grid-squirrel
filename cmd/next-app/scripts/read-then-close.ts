import type { PoolClient } from 'pg';
import { pool } from '../src/lib/db';

/**
 * Runs one read and closes the database connection before returning, for scripts with public Actions logs.
 *
 * A dropped connection raises an error event as well as failing the query. The app pool logs that event whole,
 * including the connection's details, and Node prints one that nobody listens for. Neither may reach a public
 * log, so events are ignored here. A failed read still rejects, and the caller decides what to print.
 */
export async function readThenClose<T>(read: (client: PoolClient) => Promise<T>): Promise<T> {
    pool.removeAllListeners('error');
    pool.on('error', () => {});
    // Not after `await pool.connect()`: a drop can arrive before that resolves.
    pool.on('connect', client => { client.on('error', () => {}); });
    try {
        const client = await pool.connect();
        try {
            return await read(client);
        } finally {
            client.release(true);
        }
    } finally {
        await pool.end();
    }
}
