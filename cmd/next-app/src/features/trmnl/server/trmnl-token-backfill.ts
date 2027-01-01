import { activeKeyId, decryptSecret, encryptSecret, isEncryptedToken, tokenFingerprint } from '@/lib/token-crypto';
import type { BackfillOptions, BackfillQueryable, BackfillResult } from '@/lib/tesla-token-backfill';

export async function backfillTrmnlTokens(db: BackfillQueryable, options: BackfillOptions = {}): Promise<BackfillResult> {
    const batchSize = options.batchSize ?? 100;
    const result = { scanned: 0, updated: 0, raced: 0 };
    let afterId = 0;
    for (;;) {
        const { rows } = await db.query(`SELECT id, access_token, refresh_token, access_token_fp FROM "TrmnlInstallation"
            WHERE id > $1 AND ((NULLIF(access_token, '') IS NOT NULL AND (NOT starts_with(access_token, $3) OR access_token_fp IS NULL))
              OR (NULLIF(refresh_token, '') IS NOT NULL AND NOT starts_with(refresh_token, $3)))
            ORDER BY id LIMIT $2`, [afterId, batchSize, `enc:v1:${activeKeyId()}:`]);
        if (!rows.length) break;
        for (const row of rows) {
            afterId = Number(row.id);
            result.scanned++;
            const plain = (value: unknown, column: string): string | null => {
                if (typeof value !== 'string' || !value) return null;
                return isEncryptedToken(value) ? decryptSecret(value, `TrmnlInstallation:${column}`) : value;
            };
            const access = plain(row.access_token, 'access_token');
            const refresh = plain(row.refresh_token, 'refresh_token');
            if (options.dryRun) continue;
            const sealed = (value: string | null, column: string) => value ? encryptSecret(value, `TrmnlInstallation:${column}`) : value;
            const fp = access ? tokenFingerprint(`TrmnlInstallation:access_token:${access}`) : null;
            const updated = await db.query(`UPDATE "TrmnlInstallation" SET access_token = $1, refresh_token = $2, access_token_fp = $3
                WHERE id = $4 AND access_token IS NOT DISTINCT FROM $5 AND refresh_token IS NOT DISTINCT FROM $6
                  AND access_token_fp IS NOT DISTINCT FROM $7`,
            [sealed(access, 'access_token'), sealed(refresh, 'refresh_token'), fp, row.id, row.access_token, row.refresh_token, row.access_token_fp]);
            if (updated.rowCount) result.updated++; else result.raced++;
        }
        options.onBatch?.({ ...result });
        if (rows.length < batchSize) break;
    }
    return result;
}
