import { randomUUID } from 'node:crypto';
import { pool } from '../db';
import { DCR_CLIENT_ID_PREFIX, type OAuthClientMetadata } from './types';

/** Unused self-registrations allowed per day (16 KB bodies: at most ~8 MB of rows). */
const MAX_PENDING_DCR_CLIENTS = 500;

export async function registerDcrClient(input: {
    clientName: string;
    redirectUris: string[];
    clientUri: string | null;
}): Promise<OAuthClientMetadata | null> {
    const clientId = `${DCR_CLIENT_ID_PREFIX}${randomUUID()}`;
    // Registration is unauthenticated: cap registrations nobody has used yet so
    // abandoned ones (cleaned up daily) cannot eat the shared database quota.
    const res = await pool.query(
        `INSERT INTO "OAuthClient" (client_id, client_name, redirect_uris, client_uri)
         SELECT $1, $2, $3::text[], $4
         WHERE (
             SELECT count(*) FROM "OAuthClient"
             WHERE last_used_at IS NULL AND created_at > now() - interval '24 hours'
         ) < $5`,
        [clientId, input.clientName, input.redirectUris, input.clientUri, MAX_PENDING_DCR_CLIENTS],
    );
    if (res.rowCount !== 1) return null;
    return {
        clientId,
        clientName: input.clientName,
        redirectUris: input.redirectUris,
        clientUri: input.clientUri,
        kind: 'dcr',
    };
}

export async function getDcrClient(clientId: string): Promise<OAuthClientMetadata | null> {
    if (!clientId.startsWith(DCR_CLIENT_ID_PREFIX)) return null;
    const res = await pool.query<{
        client_id: string;
        client_name: string;
        redirect_uris: string[];
        client_uri: string | null;
    }>(
        `SELECT client_id, client_name, redirect_uris, client_uri
         FROM "OAuthClient"
         WHERE client_id = $1`,
        [clientId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
        clientId: row.client_id,
        clientName: row.client_name,
        redirectUris: row.redirect_uris,
        clientUri: row.client_uri,
        kind: 'dcr',
    };
}
