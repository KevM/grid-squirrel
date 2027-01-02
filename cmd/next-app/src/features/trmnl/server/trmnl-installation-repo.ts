import { mappedHomeGuard } from '@/lib/home-membership-access';
import { safeTimingSafeEqual } from './trmnl-auth';
import { logEvent } from '@/lib/observability';
import { PAUSED_SITE_IDS } from '@/lib/history-archive/paused-alias';
import { pool, TrmnlInstallation } from '@/lib/db';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { SiteRepo } from '@/lib/site-repo';
import { decryptSecret, isEncryptedToken } from '@/lib/token-crypto';
import { installationTokenContext, claimPendingById, createInstallation, LOOSE_PENDING_MAX_AGE_MS, updateWebhookMetadata } from './installation-setup';

export { LOOSE_PENDING_MAX_AGE_MS, TrmnlPluginConflictError, type LoosePendingClaim } from './installation-setup';

// A management JWT is not a device credential. Never load a home or delete
// a link unless the supplied bearer matches this installation's stored token.
function matchesInstallationToken(token: string, stored: string | null | undefined): boolean {
    if (!token || !stored) return false;
    try {
        const expected = isEncryptedToken(stored) ? decryptSecret(stored, installationTokenContext('access_token')) : stored;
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
        return [column, value && isEncryptedToken(value) ? decryptSecret(value, installationTokenContext(column)) : value];
    })) };
}

export type PendingLookup = TrmnlInstallation | 'ambiguous' | 'mismatch' | undefined;
type InstallationRead = { includeTokens?: boolean };

// Metadata lookups must work even when the installation's credential cannot be decoded.
function installationColumns(options: InstallationRead): string {
    const metadata = 'id, uuid, site_id, installed_by_user_id, plugin_setting_id, plugin_setting_id_verified, created_at, json';
    return options.includeTokens ? metadata + ', access_token, refresh_token' : metadata;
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

    async findByUuid(uuid: string, options: InstallationRead = {}): Promise<TrmnlInstallation | undefined> {
        const { rows } = await pool.query<TrmnlInstallation>(
            `SELECT ${installationColumns(options)} FROM "TrmnlInstallation" WHERE uuid = $1`, [uuid],
        );
        return options.includeTokens ? decode(rows[0]) : rows[0];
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

    // Both site reads prefer completed installations, then the newest row.
    private async siteInstallations(siteId: string, options: InstallationRead, firstOnly: boolean) {
        const { rows } = await pool.query<TrmnlInstallation>(`
            SELECT ${installationColumns(options)} FROM "TrmnlInstallation"
            WHERE site_id = $1
            ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
            ${firstOnly ? 'LIMIT 1' : ''}
        `, [siteId]);
        return options.includeTokens ? rows.map(row => decode(row)!) : rows;
    }

    async findAllBySiteId(siteId: string, options: InstallationRead = {}): Promise<TrmnlInstallation[]> {
        return this.siteInstallations(siteId, options, false);
    }

    async findBySiteId(siteId: string, options: InstallationRead = {}): Promise<TrmnlInstallation | undefined> {
        return (await this.siteInstallations(siteId, options, true))[0];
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

    create(...args: Parameters<typeof createInstallation>) {
        return createInstallation(...args);
    }

    claimPendingById(...args: Parameters<typeof claimPendingById>) {
        return claimPendingById(...args);
    }

    updateWebhookMetadata(...args: Parameters<typeof updateWebhookMetadata>) {
        return updateWebhookMetadata(...args);
    }

    async upsertSettings(uuid: string, siteId: string, json: unknown, memberId: string): Promise<number | null> {
        const { rows } = await pool.query(`
            UPDATE "TrmnlInstallation" SET site_id = $2, json = $3
            WHERE uuid = $1 AND installed_by_user_id = $4
            RETURNING id
        `, [uuid, siteId, json, memberId]);
        return rows[0]?.id ?? null;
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
