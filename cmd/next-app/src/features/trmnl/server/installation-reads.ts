import { pool, TrmnlInstallation } from '@/lib/db';
import { SiteRepo } from '@/lib/site-repo';
import { installationAccessSql } from '@/lib/installation-access';
import { decodeInstallation, matchesInstallationToken } from './installation-credentials';

type InstallationRead = { includeTokens?: boolean };

// Metadata lookups must work even when the installation's credential cannot be decoded.
function installationColumns(options: InstallationRead): string {
    const metadata = 'id, uuid, site_id, installed_by_user_id, plugin_setting_id, plugin_setting_id_verified, created_at, json';
    return options.includeTokens ? metadata + ', access_token, refresh_token' : metadata;
}

export async function findById(id: number): Promise<TrmnlInstallation | undefined> {
    const { rows } = await pool.query('SELECT * FROM "TrmnlInstallation" WHERE id = $1', [id]);
    return decodeInstallation(rows[0] as TrmnlInstallation | undefined);
}

export async function findByUuid(uuid: string, options: InstallationRead = {}): Promise<TrmnlInstallation | undefined> {
    const { rows } = await pool.query<TrmnlInstallation>(
        `SELECT ${installationColumns(options)} FROM "TrmnlInstallation" WHERE uuid = $1`, [uuid],
    );
    return options.includeTokens ? decodeInstallation(rows[0]) : rows[0];
}

/**
 * `installerEmailVerified` is whether the account that installed this device has a confirmed email.
 * Require the original installer to retain access. Never transfer a legacy grant to a new owner.
 */
export async function findByUuidWithSite(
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
        WHERE t.uuid = $1 AND (${installationAccessSql()})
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
async function siteInstallations(siteId: string, options: InstallationRead, firstOnly: boolean) {
    const { rows } = await pool.query<TrmnlInstallation>(`
        SELECT ${installationColumns(options)} FROM "TrmnlInstallation"
        WHERE site_id = $1
        ORDER BY (plugin_setting_id IS NOT NULL) DESC, created_at DESC, id DESC
        ${firstOnly ? 'LIMIT 1' : ''}
    `, [siteId]);
    return options.includeTokens ? rows.map(row => decodeInstallation(row)!) : rows;
}

export async function findAllBySiteId(siteId: string, options: InstallationRead = {}): Promise<TrmnlInstallation[]> {
    return siteInstallations(siteId, options, false);
}

export async function findBySiteId(siteId: string, options: InstallationRead = {}): Promise<TrmnlInstallation | undefined> {
    return (await siteInstallations(siteId, options, true))[0];
}
