import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { tryRollback } from '@/lib/pg-transaction';
import { encryptSecret, tokenFingerprint } from '@/lib/token-crypto';

export const installationTokenContext = (column: string) => `TrmnlInstallation:${column}`;
const fingerprint = (token: string) => tokenFingerprint(`TrmnlInstallation:access_token:${token}`);

const pluginLock = (id: number) => `trmnl:plugin:${id}`;

// Read after acquiring the lock so a waiting transaction sees the winner's commit.
async function withSetupLock<T>(key: string, run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    let discard = false;
    try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
        const result = await run(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        discard = !(await tryRollback(client));
        throw error;
    } finally {
        client.release(discard);
    }
}

export class TrmnlPluginConflictError extends Error {
    constructor() {
        super('TRMNL plugin ID already reserved');
    }
}

// Linked setup and authenticated metadata must respect the same reservation as pending claims.
async function writeInstallation(uuid: string | null, pluginId: number | null, sql: string, params: unknown[]): Promise<number | null | 'plugin-conflict'> {
    if (pluginId === null) {
        const { rows } = await pool.query<{ id: number }>(sql, params);
        return rows[0]?.id ?? null;
    }
    return withSetupLock(pluginLock(pluginId), async client => {
        const conflict = await client.query(`
            SELECT 1 FROM "TrmnlInstallation"
            WHERE plugin_setting_id = $1 AND (uuid IS NULL OR uuid IS DISTINCT FROM $2)
            LIMIT 1
        `, [pluginId, uuid]);
        if (conflict.rows.length) return 'plugin-conflict' as const;
        const { rows } = await client.query<{ id: number }>(sql, params);
        return rows[0]?.id ?? null;
    });
}

export const LOOSE_PENDING_MAX_AGE_MS = 15 * 60 * 1000;

export interface LoosePendingClaim {
    accessToken: string;
    maxAgeMs: number;
}

// TRMNL can return the same credential on another setup attempt. Serialize
// those attempts, then take a fresh snapshot before looking for a pending row.
async function saveLooseSetup(siteId: string, installer: string, tokenFp: string, encrypted: string, json: unknown) {
    return withSetupLock(tokenFp, async client => {
        const refreshed = await client.query<{ id: number }>(`
            UPDATE "TrmnlInstallation" SET created_at = statement_timestamp()
            WHERE site_id = $1 AND installed_by_user_id = $2 AND access_token_fp = $3
              AND uuid IS NULL AND plugin_setting_id IS NULL
              AND created_at > statement_timestamp() - ($4 * interval '1 millisecond')
            RETURNING id
        `, [siteId, installer, tokenFp, LOOSE_PENDING_MAX_AGE_MS]);
        // Roll back rather than choosing among historical duplicates.
        if (refreshed.rows.length > 1) throw new Error('Ambiguous pending TRMNL setup');
        const id = refreshed.rows[0]?.id ?? (await client.query<{ id: number }>(`
            INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id, access_token_fp, access_token, json)
            VALUES ($1, $2, $3, $4, $5) RETURNING id
        `, [siteId, installer, tokenFp, encrypted, json])).rows[0].id;
        return id;
    });
}

async function saveVerifiedSetup(pluginId: number, siteId: string, installer: string, tokenFp: string, encrypted: string, json: unknown) {
    return withSetupLock(pluginLock(pluginId), async client => {
        // Only a single, identical pending setup is a retry. Never overwrite an
        // existing link, switch owners, or infer identity from the newest row.
        const { rows } = await client.query<{ id: number, same_setup: boolean }>(`
            SELECT id, (uuid IS NULL AND plugin_setting_id_verified
                AND site_id = $2 AND installed_by_user_id = $3 AND access_token_fp = $4) AS same_setup
            FROM "TrmnlInstallation" WHERE plugin_setting_id = $1 LIMIT 2 FOR UPDATE
        `, [pluginId, siteId, installer, tokenFp]);
        if (rows.length) return rows.length === 1 && rows[0].same_setup ? rows[0].id : null;

        const inserted = await client.query<{ id: number }>(`
            INSERT INTO "TrmnlInstallation" (site_id, plugin_setting_id, json, access_token,
                installed_by_user_id, plugin_setting_id_verified, access_token_fp)
            VALUES ($1, $2, $3, $4, $5, true, $6) RETURNING id
        `, [siteId, pluginId, json, encrypted, installer, tokenFp]);
        return inserted.rows[0].id;
    });
}

export async function createInstallation(
    siteId: string,
    uuid: string | null = null,
    pluginSettingId: number | null = null,
    json: unknown = null,
    accessToken: string | null = null,
    installedByUserId: string | null = null,
    options?: { allowedExistingSiteIds?: string[] | null; pluginSettingIdVerified?: boolean }
): Promise<number | null> {
    const tokenFp = accessToken ? fingerprint(accessToken) : null;
    accessToken = accessToken ? encryptSecret(accessToken, installationTokenContext('access_token')) : accessToken;
    const allowedExistingSiteIds = options?.allowedExistingSiteIds ?? null;
    const pluginSettingIdVerified = options?.pluginSettingIdVerified ?? false;
    if (uuid === null && pluginSettingId === null && installedByUserId && tokenFp && accessToken) {
        return saveLooseSetup(siteId, installedByUserId, tokenFp, accessToken, json);
    }
    if (!uuid && pluginSettingIdVerified) {
        if (!pluginSettingId || !installedByUserId || !tokenFp || !accessToken) return null;
        return saveVerifiedSetup(pluginSettingId, siteId, installedByUserId, tokenFp, accessToken, json);
    }

    // An omitted allowlist still requires the same installer. An empty one
    // permits a new link but never an update to an existing display.
    const params: unknown[] = [siteId, uuid || null, pluginSettingId, json, accessToken, installedByUserId, tokenFp];
    if (uuid) params.push(allowedExistingSiteIds);
    const onConflict = uuid ? `
        ON CONFLICT(uuid) DO UPDATE SET
            site_id = EXCLUDED.site_id,
            plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id),
            json = COALESCE(EXCLUDED.json, "TrmnlInstallation".json),
            access_token = COALESCE(EXCLUDED.access_token, "TrmnlInstallation".access_token),
            access_token_fp = COALESCE(EXCLUDED.access_token_fp, "TrmnlInstallation".access_token_fp),
            installed_by_user_id = COALESCE(EXCLUDED.installed_by_user_id, "TrmnlInstallation".installed_by_user_id)
        WHERE "TrmnlInstallation".installed_by_user_id = EXCLUDED.installed_by_user_id
          AND ($8::text[] IS NULL OR "TrmnlInstallation".site_id = ANY($8::text[]))
    ` : '';
    const result = await writeInstallation(uuid, pluginSettingId, `
        INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id, access_token_fp)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ${onConflict}
        RETURNING id
    `, params);
    if (result !== 'plugin-conflict') return result;
    if (uuid && allowedExistingSiteIds !== null) throw new TrmnlPluginConflictError();
    return null;
}

export async function updateWebhookMetadata(
    id: number,
    uuid: string,
    expectedSiteId: string,
    pluginSettingId: number,
    json: unknown
): Promise<boolean> {
    const updatedId = await writeInstallation(uuid, pluginSettingId, `
        UPDATE "TrmnlInstallation"
        SET plugin_setting_id = COALESCE($4, plugin_setting_id),
            json = $5
        WHERE id = $1
          AND uuid = $2
          AND site_id = $3
        RETURNING id
    `, [id, uuid, expectedSiteId, pluginSettingId, json]);
    return typeof updatedId === 'number';
}

export async function claimPendingById(
    id: number,
    uuid: string,
    pluginSettingId: number,
    json: unknown,
    loose?: LoosePendingClaim,
): Promise<boolean> {
    // Match again at write time in case setup inserted another candidate
    // or the originally authenticated row expired after the lookup.
    const looseMatch = loose ? `
          AND plugin_setting_id IS NULL
          AND (access_token_fp = $7 OR (access_token_fp IS NULL AND access_token = $5))
          AND created_at > statement_timestamp() - ($6 * interval '1 millisecond')
          AND NOT EXISTS (
              SELECT 1 FROM "TrmnlInstallation" other
              WHERE other.id <> $4
                AND other.uuid IS NULL
                AND other.plugin_setting_id IS NULL
                AND (other.access_token_fp = $7 OR (other.access_token_fp IS NULL AND other.access_token = $5))
                AND other.created_at > statement_timestamp() - ($6 * interval '1 millisecond')
          )` : '';
    const params = [uuid, pluginSettingId, json, id];
    if (loose) params.push(loose.accessToken, loose.maxAgeMs, fingerprint(loose.accessToken));
    return withSetupLock(pluginLock(pluginSettingId), async client => {
        const { rows } = await client.query(`
            UPDATE "TrmnlInstallation"
            SET uuid = $1, plugin_setting_id = $2, json = $3
            WHERE id = $4 AND uuid IS NULL
              AND NOT EXISTS (
                  SELECT 1 FROM "TrmnlInstallation" other
                  WHERE other.id <> $4 AND other.plugin_setting_id = $2
              )
              ${loose ? looseMatch : 'AND plugin_setting_id = $2 AND plugin_setting_id_verified'}
            RETURNING id
        `, params);
        return rows.length === 1;
    }).catch((error: unknown) => {
        // Distinct plugin locks can race for one device. After rollback the
        // webhook can use its existing retry/conflict check on the pending row.
        if (error && typeof error === 'object' && 'code' in error && error.code === '23505'
            && 'constraint' in error && error.constraint === 'TrmnlInstallation_uuid_key') return false;
        throw error;
    });
}
