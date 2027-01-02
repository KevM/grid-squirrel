import { pool, TrmnlInstallation } from '@/lib/db';
import { matchesInstallationToken } from './installation-credentials';

// Management uses the web session. A broken device credential must not reveal a link.
export async function findSettingsByUuid(uuid: string) {
    const { rows } = await pool.query<Pick<TrmnlInstallation, 'site_id' | 'installed_by_user_id' | 'plugin_setting_id' | 'json'>>(`
        SELECT site_id, installed_by_user_id, plugin_setting_id, json
        FROM "TrmnlInstallation" WHERE uuid = $1
    `, [uuid]);
    return rows.at(0);
}

export async function upsertSettings(uuid: string, siteId: string, json: unknown, memberId: string): Promise<number | null> {
    const { rows } = await pool.query(`
        UPDATE "TrmnlInstallation" SET site_id = $2, json = $3
        WHERE uuid = $1 AND installed_by_user_id = $4
        RETURNING id
    `, [uuid, siteId, json, memberId]);
    return rows[0]?.id ?? null;
}

export async function updateJson(id: number, json: unknown): Promise<void> {
    await pool.query(
        'UPDATE "TrmnlInstallation" SET json = $1 WHERE id = $2',
        [json, id]
    );
}

export async function updateCarouselIndex(id: number, carouselIndex: number): Promise<void> {
    await pool.query(
        'UPDATE "TrmnlInstallation" SET json = jsonb_set(COALESCE(json, \'{}\'::jsonb), \'{carousel_index}\', to_jsonb($1::int), true) WHERE id = $2',
        [carouselIndex, id]
    );
}

export async function deleteIfTokenMatches(uuid: string, token: string): Promise<boolean> {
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
