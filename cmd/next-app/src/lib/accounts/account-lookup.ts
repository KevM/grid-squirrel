import { pool, type User } from '../db';
import type { TeslaConnectionState } from '../tesla-refresh-outcome';
import { decryptUserTokens } from '../tesla-credential-storage';

type Connection = TeslaConnectionState & { has_refresh_token: boolean };
type GateState = Connection & { email_verified: boolean; has_tesla_subject: boolean };

// Neither connection check needs to read an encrypted token into the application.
const connectionColumns = `is_active, auth_status, tesla_refresh_state, refresh_lock_expires,
    tesla_refresh_retry_after, (refresh_token IS NOT NULL AND refresh_token <> '') AS has_refresh_token`;

export async function getTeslaConnectionState(userId: string): Promise<Connection | null> {
    const result = await pool.query<Connection>(`SELECT ${connectionColumns} FROM "User" WHERE id = $1`, [userId]);
    return result.rows[0] ?? null;
}

export async function getGateState(userId: string): Promise<GateState | null> {
    const result = await pool.query<GateState>(`
        SELECT ${connectionColumns},
               email_verified_at IS NOT NULL AS email_verified,
               tesla_subject IS NOT NULL AS has_tesla_subject
        FROM "User" WHERE id = $1
    `, [userId]);
    return result.rows[0] ?? null;
}

// Tesla's profile address and a confirmed sign-in address carry different authority.
const predicates = {
    id: 'id = $1',
    teslaEmail: 'LOWER(tesla_email) = LOWER($1) ORDER BY id LIMIT 1',
    confirmedEmail: 'LOWER(email) = LOWER($1) AND email_verified_at IS NOT NULL ORDER BY id LIMIT 1',
    teslaSubject: 'tesla_subject = $1',
};

export async function lookupAccount(key: keyof typeof predicates, value: string): Promise<User | null> {
    const { rows } = await pool.query<User>(`SELECT * FROM "User" WHERE ${predicates[key]}`, [value]);
    const user = rows[0];
    return user ? decryptUserTokens(user, user.id) : null;
}
