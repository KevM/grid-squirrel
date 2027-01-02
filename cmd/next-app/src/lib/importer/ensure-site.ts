import { isDeepStrictEqual } from 'node:util';
import type { EnergySiteInfo } from '../tesla-fleet-contract';
import type { TeslaClient } from '../tesla-client';
import type { SiteRepo } from '../site-repo';
import type * as accountOps from '../user-repo';
import { TariffRepo } from '@/features/rate-plans/server/tariff-repo';
import { settleTeslaSyncAttempts } from '@/features/rate-plans/server/settle-tesla-sync';
import { siteTariff, buildDefaultTariff } from './tariff-parser';

export async function ensureSite(
    client: Pick<TeslaClient, 'getEnergySiteInfo'>,
    siteRepo: SiteRepo,
    userRepo: Pick<typeof accountOps, 'updateLastChecked'>,
    siteId: string,
    createdByUserId?: string,
    teslaId = siteId,
) {
    try {
        const info = await client.getEnergySiteInfo(teslaId);

        // Update last_checked_at since we successfully called the API
        const siteForUser = await siteRepo.getSite(siteId);
        if (siteForUser?.user_id) {
            await userRepo.updateLastChecked(siteForUser.user_id);
        }

        const existingJson = await siteRepo.getSiteJson(siteId);
        const previous = existingJson as EnergySiteInfo | null;
        let tariffsChanged = !previous || !isDeepStrictEqual(previous.tariff_content_v2, info.tariff_content_v2);

        const storedTimezone = await siteRepo.upsertSite({
            createdByUserId,
            id: siteId,
            name: info.site_name,
            utility: info.tariff_content_v2?.utility ?? null,
            installed: info.installation_date,
            timezone: info.installation_time_zone,
            json: info,
        });
        // Kept back while the site has day records (see UPSERT_SITE_SQL); an operator re-keys them.
        if (storedTimezone && info.installation_time_zone && info.installation_time_zone !== 'UTC' && storedTimezone !== info.installation_time_zone) {
            console.warn(`[Import] Site ${siteId} reports timezone ${info.installation_time_zone} but keeps ${storedTimezone}: its day records are keyed to the stored timezone`);
        }

        // Equal (or absent) tariff content proves nothing when no tariff was ever stored: a fresh
        // placeholder has json = {}, and a failed first import leaves json current without a tariff.
        if (!tariffsChanged && await siteRepo.needsInitialImport(siteId)) {
            tariffsChanged = true;
        }

        if (tariffsChanged) {
            console.log(`Tariff content changed for site ${siteId}, updating tariffs...`);
            const { parsed, metadata } = info.tariff_content_v2
                ? siteTariff(info.tariff_content_v2, info.site_name)
                : { parsed: buildDefaultTariff('Default Rate'), metadata: undefined };
            await new TariffRepo().addTariffVersion(siteId, parsed, metadata);
        } else {
            console.log(`Tariff content unchanged for site ${siteId}, skipping tariff update.`);
        }

        // Runs on every import: a plan imported while its attempt was still sending, or after a failed
        // settle, arrives as unchanged content and must still settle.
        await settleTeslaSyncAttempts(siteId, info);

        // Invalidate cache to ensure subsequent fetches get the new/confirmed schema/json
        siteRepo.invalidateCache(siteId);

        return siteRepo.getSite(siteId);
    } catch (e: unknown) {
        console.error(`Error ensuring site ${siteId}`, e);
        throw e;
    }
}
