import { pool } from '@/lib/db';

/**
 * Fixed-window request counters kept in Postgres so every app instance adds to
 * the same window. Each table is listed here with its key column; callers pick
 * a table by name and never supply SQL or identifiers.
 */
const COUNTER_KEY_COLUMNS = {
    GrantRateLimit: 'grant_id',
    AuthRateLimit: 'bucket',
} as const;

export type CounterTable = keyof typeof COUNTER_KEY_COLUMNS;

export interface CounterWindow {
    count: number;
    windowStart: Date;
}

/** Postgres `undefined_table`: the deploy went live before its migration ran. */
const UNDEFINED_TABLE = '42P01';

export function isUndefinedTable(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === UNDEFINED_TABLE;
}

function bumpSql(table: CounterTable): string {
    const key = COUNTER_KEY_COLUMNS[table];
    // One atomic statement: start a new window once the old one has elapsed,
    // otherwise count this request in the current one.
    return `
INSERT INTO "${table}" (${key}, window_start, count) VALUES ($1, $2, 1)
ON CONFLICT (${key}) DO UPDATE SET
    window_start = CASE WHEN "${table}".window_start <= $2::timestamptz - make_interval(secs => $3)
                        THEN $2 ELSE "${table}".window_start END,
    count = CASE WHEN "${table}".window_start <= $2::timestamptz - make_interval(secs => $3)
                 THEN 1 ELSE "${table}".count + 1 END
RETURNING count, window_start`;
}

const BUMP_SQL: Record<CounterTable, string> = {
    GrantRateLimit: bumpSql('GrantRateLimit'),
    AuthRateLimit: bumpSql('AuthRateLimit'),
};

/**
 * Counts one request against `key` in the current window and returns the
 * window's count after it. Throws on database errors; callers decide whether
 * to fail open or closed.
 */
export async function bumpFixedWindow(table: CounterTable, key: string, windowSeconds: number, now: Date): Promise<CounterWindow> {
    const result = await pool.query<{ count: number; window_start: Date }>(BUMP_SQL[table], [key, now, windowSeconds]);
    const row = result.rows[0];
    if (!row) throw new Error(`${table} upsert returned no row`);
    return { count: row.count, windowStart: row.window_start };
}

/** Whole seconds until a window that started at `windowStart` ends, at least 1. */
export function secondsUntilWindowEnds(windowStart: Date, windowSeconds: number, now: Date): number {
    const windowEndMs = new Date(windowStart).getTime() + windowSeconds * 1000;
    return Math.max(1, Math.ceil((windowEndMs - now.getTime()) / 1000));
}
