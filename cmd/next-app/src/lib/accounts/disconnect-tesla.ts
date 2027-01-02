import { ActiveBatterySaverError, lockBatterySaverSites } from '@/features/battery-saver/server/battery-saver-guard';
import { pool } from '../db';
import { siteMembershipEnabled } from '../site-membership-flag';
import { withTransaction } from '../pg-transaction';

export async function disconnectTesla(userId: string): Promise<'disconnected' | 'already_disconnected' | 'battery_saver_active'> {
    try {
        return await withTransaction(pool, async client => {
            const connected = await client.query(`
                SELECT id FROM "User" WHERE id = $1
                AND (refresh_token IS NOT NULL OR access_token IS NOT NULL) FOR UPDATE
            `, [userId]);
            if (!connected.rowCount) {
                return 'already_disconnected';
            }
            await lockBatterySaverSites(client, userId, [], siteMembershipEnabled());
            await client.query(`
                UPDATE "User" SET
                    access_token = NULL, refresh_token = NULL, refresh_token_fp = NULL, token_expires_at = NULL,
                    auth_status = 'revoked', tesla_refresh_state = 'reconnect_required',
                    tesla_refresh_attempt_id = NULL, is_refreshing = 0, refresh_lock_expires = 0,
                    tesla_credential_generation = tesla_credential_generation + 1,
                    tesla_disconnected_at = now()
                WHERE id = $1
            `, [userId]);
            return 'disconnected';
        });
    } catch (error) {
        if (error instanceof ActiveBatterySaverError) return 'battery_saver_active';
        throw error;
    }
}
