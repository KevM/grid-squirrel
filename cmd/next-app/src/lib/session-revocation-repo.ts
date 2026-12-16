import { MAX_SESSION_SECONDS } from './auth-jwt';
import { createHash } from 'node:crypto';
import { pool } from './db';

function fingerprint(sessionId: string): string {
    return createHash('sha256').update(sessionId).digest('hex');
}

export interface SessionIdentity {
    sessionId: string;
    originalIat: number;
}

export async function isSessionLive(identity: SessionIdentity, db: Pick<typeof pool, 'query'> = pool): Promise<boolean> {
    if (!identity.sessionId || !Number.isSafeInteger(identity.originalIat)) return false;
    if (await isSessionRevoked(identity.sessionId, db)) return false;
    const now = Math.floor(Date.now() / 1000);
    return identity.originalIat <= now && identity.originalIat + MAX_SESSION_SECONDS > now;
}

export async function isSessionRevoked(sessionId: string, db: Pick<typeof pool, 'query'> = pool): Promise<boolean> {
    const result = await db.query('SELECT 1 FROM "RevokedWebSession" WHERE id = $1 AND expires_at > now()', [fingerprint(sessionId)]);
    return (result.rowCount ?? 0) > 0;
}

export async function revokeSession(sessionId: string, origin: number): Promise<void> {
    await pool.query(`INSERT INTO "RevokedWebSession" (id, expires_at)
        VALUES ($1, to_timestamp($2))
        ON CONFLICT (id) DO UPDATE SET expires_at = GREATEST("RevokedWebSession".expires_at, EXCLUDED.expires_at)`,
    [fingerprint(sessionId), origin + MAX_SESSION_SECONDS]);
    await pool.query('DELETE FROM "RevokedWebSession" WHERE expires_at <= now()');
}
