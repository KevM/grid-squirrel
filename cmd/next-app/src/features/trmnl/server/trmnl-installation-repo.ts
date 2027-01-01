import { mappedHomeGuard } from '@/lib/home-membership-access';
import type { PoolClient } from 'pg';
import { safeTimingSafeEqual } from './trmnl-auth';
import { logEvent } from '@/lib/observability';
import { tryRollback } from '@/lib/pg-transaction';
import { PAUSED_SITE_IDS } from '@/lib/history-archive/paused-alias';
import { pool, TrmnlInstallation } from '@/lib/db';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { SiteRepo } from '@/lib/site-repo';
import { decryptSecret, encryptSecret, isEncryptedToken, tokenFingerprint } from '@/lib/token-crypto';

const context = (column: string) => `TrmnlInstallation:${column}`;
const fingerprint = (token: string) => tokenFingerprint(`TrmnlInstallation:access_token:${token}`);
// A management JWT is not a device credential. Never load a home or delete
// a link unless the supplied bearer matches this installation's stored token.
function matchesInstallationToken(token: string, stored: string | null | undefined): boolean {
    if (!token || !stored) return false;
    try {
        const expected = isEncryptedToken(stored) ? decryptSecret(stored, context('access_token')) : stored;
        return safeTimingSafeEqual(token, expected);
    } catch {
        logEvent('error', 'trmnl.credential.unreadable');
        return false;
    }
}

function decode(row: TrmnlInstallation | undefined): TrmnlInstallation | undefined {
    if (!row) return row;
    const { access_token_fp: _fingerprint, ...safe } = row as TrmnlInstallation & { access_token_fp?: string | null };
    void _fingerprint;
    return { ...safe, ...Object.fromEntries((['access_token', 'refresh_token'] as const).filter(column => column in row).map(column => {
        const value = row[column];
        return [column, value && isEncryptedToken(value) ? decryptSecret(value, context(column)) : value];
    })) };
}


export type PendingLookup = TrmnlInstallation | 'ambiguous' | 'mismatch' | undefined;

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

export class TrmnlInstallationRepo {
    // === Queries (Read Operations) ===
    async findById(id: number): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query('SELECT * FROM "TrmnlInstallation" WHERE id = $1', [id]);
        return decode(rows[0] as TrmnlInstallation | undefined);
    }

    // Management uses the web session. A broken device credential must not reveal a link.
    async findSettingsByUuid(uuid: string) {
        const { rows } = await pool.query<Pick<TrmnlInstallation, 'site_id' | 'installed_by_user_id' | 'plugin_setting_id' | 'json'>>(`
            SELECT site_id, installed_by_user_id, plugin_setting_id, json
            FROM "TrmnlInstallation" WHERE uuid = $1
        `, [uuid]);
        return rows.at(0);
    }

    async findByUuid(uuid: string): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query('SELECT * FROM "TrmnlInstallation" WHERE uuid = $1', [uuid]);
        return decode(rows[0] as TrmnlInstallation | undefined);
    }

    /**
     * `installerEmailVerified` is whether the account that installed this device has a confirmed email.
     * Require the original installer to retain access. Never transfer a legacy grant to a new owner.
     */
    async findByUuidWithSite(
        uuid: string,
        options: { includeTokens?: false } | { includeTokens: true; deviceToken: string } = {}
    ): Promise<{ installation: TrmnlInstallation; site: import('@/lib/db').SiteWithTariffs; installerEmailVerified: boolean | null } | undefined> {
        const { rows } = await pool.query(`
            SELECT t.id, t.uuid, t.site_id, t.installed_by_user_id, t.plugin_setting_id,
                   t.created_at, t.json, t.access_token,
                   (u.email_verified_at IS NOT NULL) AS installer_email_verified,
                   (u.id IS NOT NULL) AS installer_found
            FROM "TrmnlInstallation" t
            INNER JOIN "Site" s ON s.id = t.site_id
            INNER JOIN "User" u ON u.id = t.installed_by_user_id AND u.is_active = true
            ${siteMembershipEnabled()
                ? `INNER JOIN "SiteMember" sm ON sm.site_id = t.site_id AND sm.user_id = u.id AND sm.access_suspended_at IS NULL ${mappedHomeGuard('sm')}`
                : 'AND s.user_id = u.id AND NOT EXISTS (SELECT 1 FROM "SiteMember" blocked WHERE blocked.site_id = t.site_id AND blocked.user_id = u.id AND blocked.access_suspended_at IS NOT NULL)'}
            WHERE t.uuid = $1 AND t.site_id NOT IN (${PAUSED_SITE_IDS})
        `, [uuid]);
        const row = rows[0] as (TrmnlInstallation & { installer_email_verified?: boolean; installer_found?: boolean }) | undefined;
        if (!row) return undefined;
        const { installer_email_verified: installerVerified, installer_found: installerFound, access_token, ...installation } = row;
        if (options.includeTokens && !matchesInstallationToken(options.deviceToken, access_token)) return undefined;
        const installerEmailVerified = installerFound ? installerVerified === true : null;

        // Deliberately no includeJson: the markup poll is the hot caller and
        // only needs the currency code, which SiteRepo.getSiteCurrencyCode
        // extracts in SQL without transferring the EnergySiteInfo blob.
        const site = await new SiteRepo().getSite(installation.site_id, { includeTokens: options.includeTokens });
        if (!site) return undefined;

        return { installation, site, installerEmailVerified };
    }

    /** Every install on the site, in the order findBySiteId picks from (finished installs first, then newest). */
    async findAllBySiteId(siteId: string): Promise<TrmnlInstallation[]> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation"
            WHERE site_id = $1
            ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
        `, [siteId]);
        return (rows as TrmnlInstallation[]).map(row => decode(row)!);
    }

    async findBySiteId(siteId: string): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation" 
            WHERE site_id = $1 
            ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
            LIMIT 1
        `, [siteId]);
        return decode(rows[0] as TrmnlInstallation | undefined);
    }

    async findPendingByPluginId(pluginSettingId: number, token?: string): Promise<PendingLookup> {
        const { rows } = await pool.query<TrmnlInstallation>(`
            SELECT * FROM "TrmnlInstallation"
            WHERE plugin_setting_id = $1 AND uuid IS NULL LIMIT 2
        `, [pluginSettingId]);
        if (rows.length > 1) {
            // Never disclose a legacy collision to an unauthenticated caller.
            if (token !== undefined && !rows.some(row => matchesInstallationToken(token, row.access_token))) {
                return 'mismatch';
            }
            return 'ambiguous';
        }
        return rows[0]?.plugin_setting_id_verified ? decode(rows[0]) : undefined;
    }

    async findLatestLoosePending(): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation" 
            WHERE uuid IS NULL AND plugin_setting_id IS NULL 
            ORDER BY created_at DESC 
            LIMIT 1
        `);
        return decode(rows[0] as TrmnlInstallation | undefined);
    }

    async findRecentLoosePending(maxAgeMs = LOOSE_PENDING_MAX_AGE_MS): Promise<TrmnlInstallation[]> {
        const { rows } = await pool.query(`
            SELECT * FROM "TrmnlInstallation"
            WHERE uuid IS NULL
              AND plugin_setting_id IS NULL
              AND created_at >= NOW() - ($1 * interval '1 millisecond')
            ORDER BY created_at DESC, id DESC
        `, [maxAgeMs]);
        return (rows as TrmnlInstallation[]).map(row => decode(row)!);
    }

    // === Commands (Write/Mutate Operations) ===
    // TRMNL can return the same credential on another setup attempt. Serialize
    // those attempts, then take a fresh snapshot before looking for a pending row.
    private async saveLooseSetup(siteId: string, installer: string, tokenFp: string, encrypted: string, json: unknown) {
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

    private async saveVerifiedSetup(pluginId: number, siteId: string, installer: string, tokenFp: string, encrypted: string, json: unknown) {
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

    async create(
        siteId: string,
        uuid: string | null = null,
        pluginSettingId: number | null = null,
        json: unknown = null,
        accessToken: string | null = null,
        installedByUserId: string | null = null,
        options?: { allowedExistingSiteIds?: string[] | null; pluginSettingIdVerified?: boolean }
    ): Promise<number | null> {
        const tokenFp = accessToken ? fingerprint(accessToken) : null;
        accessToken = accessToken ? encryptSecret(accessToken, context('access_token')) : accessToken;
        const allowedExistingSiteIds = options?.allowedExistingSiteIds ?? null;
        const pluginSettingIdVerified = options?.pluginSettingIdVerified ?? false;
        if (uuid === null && pluginSettingId === null && installedByUserId && tokenFp && accessToken) {
            return this.saveLooseSetup(siteId, installedByUserId, tokenFp, accessToken, json);
        }
        if (uuid && allowedExistingSiteIds !== null) {
            const params = [siteId, uuid, pluginSettingId, json, accessToken, installedByUserId, allowedExistingSiteIds, tokenFp];
            const query = `
                INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id, access_token_fp)
                VALUES ($1, $2, $3, $4, $5, $6, $8)
                ON CONFLICT(uuid) DO UPDATE SET 
                    site_id = EXCLUDED.site_id,
                    plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id),
                    json = COALESCE(EXCLUDED.json, "TrmnlInstallation".json),
                    access_token = COALESCE(EXCLUDED.access_token, "TrmnlInstallation".access_token),
                    access_token_fp = COALESCE(EXCLUDED.access_token_fp, "TrmnlInstallation".access_token_fp),
                    installed_by_user_id = COALESCE(EXCLUDED.installed_by_user_id, "TrmnlInstallation".installed_by_user_id)
                WHERE "TrmnlInstallation".site_id = ANY($7::text[])
                  AND "TrmnlInstallation".installed_by_user_id = EXCLUDED.installed_by_user_id
                RETURNING id
            `;
            const result = await writeInstallation(uuid, pluginSettingId, query, params);
            if (result === 'plugin-conflict') throw new TrmnlPluginConflictError();
            return result;
        }

        if (!uuid && pluginSettingIdVerified) {
            if (!pluginSettingId || !installedByUserId || !tokenFp || !accessToken) return null;
            return this.saveVerifiedSetup(pluginSettingId, siteId, installedByUserId, tokenFp, accessToken, json);
        }

        const params = [siteId, uuid || null, pluginSettingId, json, accessToken, installedByUserId, tokenFp];
        const query = uuid ? `
            INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id, access_token_fp)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT(uuid) DO UPDATE SET 
                site_id = EXCLUDED.site_id,
                plugin_setting_id = COALESCE(EXCLUDED.plugin_setting_id, "TrmnlInstallation".plugin_setting_id),
                json = COALESCE(EXCLUDED.json, "TrmnlInstallation".json),
                access_token = COALESCE(EXCLUDED.access_token, "TrmnlInstallation".access_token),
                    access_token_fp = COALESCE(EXCLUDED.access_token_fp, "TrmnlInstallation".access_token_fp),
                installed_by_user_id = COALESCE(EXCLUDED.installed_by_user_id, "TrmnlInstallation".installed_by_user_id)
            WHERE "TrmnlInstallation".installed_by_user_id = EXCLUDED.installed_by_user_id
            RETURNING id
        ` : `
            INSERT INTO "TrmnlInstallation" (site_id, uuid, plugin_setting_id, json, access_token, installed_by_user_id, access_token_fp)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING id
        `;
        const result = await writeInstallation(uuid, pluginSettingId, query, params);
        return result === 'plugin-conflict' ? null : result;
    }

    async upsertSettings(uuid: string, siteId: string, json: unknown, memberId: string): Promise<number | null> {
        const { rows } = await pool.query(`
            UPDATE "TrmnlInstallation" SET site_id = $2, json = $3
            WHERE uuid = $1 AND installed_by_user_id = $4
            RETURNING id
        `, [uuid, siteId, json, memberId]);
        return rows[0]?.id ?? null;
    }

    async updateWebhookMetadata(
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

    async updateJson(id: number, json: unknown): Promise<void> {
        await pool.query(
            'UPDATE "TrmnlInstallation" SET json = $1 WHERE id = $2',
            [json, id]
        );
    }

    async updateCarouselIndex(id: number, carouselIndex: number): Promise<void> {
        await pool.query(
            'UPDATE "TrmnlInstallation" SET json = jsonb_set(COALESCE(json, \'{}\'::jsonb), \'{carousel_index}\', to_jsonb($1::int), true) WHERE id = $2',
            [carouselIndex, id]
        );
    }

    async claimPendingById(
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

    async deleteIfTokenMatches(uuid: string, token: string): Promise<boolean> {
        const { rows } = await pool.query<Pick<TrmnlInstallation, 'id' | 'access_token'>>(
            'SELECT id, access_token FROM "TrmnlInstallation" WHERE uuid = $1', [uuid]
        );
        const row = rows[0];
        if (!row || !matchesInstallationToken(token, row.access_token)) return false;
        // A replacement installation or rotated credential must survive a stale uninstall.
        const result = await pool.query(
            'DELETE FROM "TrmnlInstallation" WHERE id = $1 AND uuid = $2 AND access_token = $3',
            [row.id, uuid, row.access_token]
        );
        return result.rowCount === 1;
    }
}
