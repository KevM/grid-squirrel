import { NextResponse } from 'next/server';
import { pool } from './db';
import { controls, isControl, type Control, type ControlSnapshot } from './emergency-control-types';
import { logEvent } from './observability';

const columns = Object.keys(controls).join(', ');

// No caching. A missing row or unreadable switch blocks only the guarded operation.
export async function isPaused(control: Control): Promise<boolean> {
    try {
        const { rows } = await pool.query<ControlSnapshot['state']>(
            `SELECT ${columns} FROM "BatterySaverControl" WHERE singleton`);
        const paused = rows[0]?.[control];
        if (typeof paused !== 'boolean') throw new Error('Missing control');
        if (!paused) return false;
        logEvent('warn', 'emergency.blocked', { control });
    } catch {
        logEvent('error', 'emergency.read-failed', { control });
    }
    return true;
}

export function pausedResponse(headers?: HeadersInit) {
    const result = new Headers(headers);
    result.set('Cache-Control', 'private, no-store');
    return NextResponse.json({ error: 'temporarily_unavailable' }, { status: 503, headers: result });
}

export async function readControls(): Promise<ControlSnapshot> {
    const { rows } = await pool.query<ControlSnapshot['state']>(
        `SELECT revision, ${columns} FROM "BatterySaverControl" WHERE singleton`);
    if (!rows[0]) throw new Error('Emergency controls missing');
    const history = await pool.query<ControlSnapshot['history'][number]>(
        'SELECT actor, control, paused, changed_at FROM "EmergencyControlAudit" ORDER BY id DESC LIMIT 20');
    return { state: rows[0], history: history.rows };
}

export async function changeControl(control: Control, paused: boolean, revision: number, actor: string): Promise<boolean> {
    if (!isControl(control)) throw new Error('Unknown control');
    // Transaction-local operator identity cannot leak through the connection pool.
    const result = await pool.query(`
        WITH operator AS MATERIALIZED (SELECT set_config('pwusage.operator', $3, true))
        UPDATE "BatterySaverControl" SET ${control} = $1 FROM operator
        WHERE singleton AND revision = $2 AND ${control} <> $1
    `, [paused, revision, actor]);
    return result.rowCount === 1;
}
