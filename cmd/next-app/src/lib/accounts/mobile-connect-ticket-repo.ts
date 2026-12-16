import { isSessionLive, type SessionIdentity } from '../session-revocation-repo';
import { pool } from '@/lib/db';
import { hashCarryoverSecret, newCarryoverSecret } from './session-carryover-repo';

const CLEANUP_BATCH_SIZE = 100;

export type TicketSession = SessionIdentity & { userId: string; sessionVersion: number };

type TicketRow = { user_id: string; session_version: number; session_id: string | null; original_iat: string | null };

async function checkedTicket(row: TicketRow): Promise<MobileConnectTicketClaim> {
    const identity = { sessionId: row.session_id ?? '', originalIat: Number(row.original_iat) };
    if (!await isSessionLive(identity)) return { ok: false, reason: 'stale_session' };
    return { ok: true, userId: row.user_id, sessionVersion: row.session_version, ...identity };
}

export type MobileConnectTicketClaim =
    | ({ ok: true } & TicketSession)
    | { ok: false; reason: 'unknown' | 'used' | 'expired' | 'stale_session' };

/**
 * Stores one single-use ticket valid for 10 minutes (a Tesla login attempt's lifetime) and returns the raw ticket. Only its hash is
 * stored. Also drops this account's earlier unconsumed tickets (superseded) and, in a bounded batch,
 * rows that expired more than a day ago.
 */
export async function createMobileConnectTicket(input: TicketSession): Promise<string> {
    await pool.query(
        `DELETE FROM "MobileConnectTicket"
         WHERE ticket_hash IN (
             SELECT ticket_hash FROM "MobileConnectTicket"
             WHERE expires_at < now() - interval '1 day'
             ORDER BY expires_at
             LIMIT $1
         )`,
        [CLEANUP_BATCH_SIZE],
    );
    await pool.query(`DELETE FROM "MobileConnectTicket" WHERE user_id = $1 AND consumed_at IS NULL`, [input.userId]);
    const ticket = newCarryoverSecret();
    await pool.query(
        `INSERT INTO "MobileConnectTicket" (ticket_hash, user_id, session_version, session_id, original_iat, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes')`,
        [hashCarryoverSecret(ticket), input.userId, input.sessionVersion, input.sessionId, input.originalIat],
    );
    return ticket;
}

/**
 * Consumes a ticket in one conditional UPDATE, so two racing claims cannot both win. When nothing
 * was consumed, a second read says whether the ticket was used, expired or never issued.
 */
export async function claimMobileConnectTicket(ticket: string): Promise<MobileConnectTicketClaim> {
    const ticketHash = hashCarryoverSecret(ticket);
    const claimed = await pool.query<TicketRow>(
        `UPDATE "MobileConnectTicket" SET consumed_at = now()
         WHERE ticket_hash = $1 AND consumed_at IS NULL AND expires_at > now()
         RETURNING user_id, session_version, session_id, original_iat`,
        [ticketHash],
    );
    const row = claimed.rows[0];
    if (row) return checkedTicket(row);

    const state = await pool.query<{ consumed_at: Date | null }>(
        `SELECT consumed_at FROM "MobileConnectTicket" WHERE ticket_hash = $1`,
        [ticketHash],
    );
    const current = state.rows[0];
    if (!current) return { ok: false, reason: 'unknown' };
    if (current.consumed_at) return { ok: false, reason: 'used' };
    return { ok: false, reason: 'expired' };
}

/**
 * Reads a ticket without consuming it: same answer as a claim would give right now. `/login` uses it to
 * refuse an unusable ticket early and stays reload-safe; only the Tesla callback claims.
 */
export async function peekMobileConnectTicket(ticket: string): Promise<MobileConnectTicketClaim> {
    const found = await pool.query<TicketRow & { consumed_at: Date | null; expired: boolean }>(
        `SELECT user_id, session_version, session_id, original_iat, consumed_at, expires_at <= now() AS expired
         FROM "MobileConnectTicket" WHERE ticket_hash = $1`,
        [hashCarryoverSecret(ticket)],
    );
    const row = found.rows[0];
    if (!row) return { ok: false, reason: 'unknown' };
    if (row.consumed_at) return { ok: false, reason: 'used' };
    if (row.expired) return { ok: false, reason: 'expired' };
    return checkedTicket(row);
}
