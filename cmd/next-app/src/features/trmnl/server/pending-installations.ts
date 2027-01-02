import { pool, TrmnlInstallation } from '@/lib/db';
import { LOOSE_PENDING_MAX_AGE_MS } from './installation-setup';
import { decodeInstallation, matchesInstallationToken } from './installation-credentials';

export type PendingLookup = TrmnlInstallation | 'ambiguous' | 'mismatch' | undefined;

export async function findPendingByPluginId(pluginSettingId: number, token?: string): Promise<PendingLookup> {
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
    return rows[0]?.plugin_setting_id_verified ? decodeInstallation(rows[0]) : undefined;
}

export async function findRecentLoosePending(maxAgeMs = LOOSE_PENDING_MAX_AGE_MS): Promise<TrmnlInstallation[]> {
    const { rows } = await pool.query(`
        SELECT * FROM "TrmnlInstallation"
        WHERE uuid IS NULL
          AND plugin_setting_id IS NULL
          AND created_at >= NOW() - ($1 * interval '1 millisecond')
        ORDER BY created_at DESC, id DESC
    `, [maxAgeMs]);
    return (rows as TrmnlInstallation[]).map(row => decodeInstallation(row)!);
}
