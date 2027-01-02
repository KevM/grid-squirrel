import type { EnergySiteInfo, TariffV2 } from '@/lib/tesla-fleet-contract';
import { TeslaTariffSyncRepo } from './tesla-tariff-sync-repo';
import { teslaPlansMatch } from '../domain/tesla-plan';
import { readTeslaPlan } from './tesla-tou-sync';

/** A stored Sync to Tesla payload that has the shape of a TariffV2 with at least a seasons map and energy charges. */
function isUsableSentTariff(content: unknown): content is TariffV2 {
    if (typeof content !== 'object' || content === null) return false;
    const { seasons, energy_charges } = content as Partial<TariffV2>;
    return typeof seasons === 'object' && seasons !== null && Object.keys(seasons).length > 0
        && typeof energy_charges === 'object' && energy_charges !== null;
}

/**
 * Confirms each `unconfirmed` Sync to Tesla attempt whose sent plan (`sent_content`) Tesla now stores.
 * Each attempt is compared with what was sent, never with PWUsage's plan today. An attempt whose
 * `sent_content` is not a usable TariffV2 is skipped. A failure here never fails the import.
 */
export async function settleTeslaSyncAttempts(siteId: string, info: EnergySiteInfo): Promise<void> {
    try {
        if (!info.tariff_content_v2) return;
        const syncRepo = new TeslaTariffSyncRepo();
        const unconfirmed = await syncRepo.listUnconfirmed(siteId);
        if (unconfirmed.length === 0) return;

        const tesla = info.tariff_content_v2;
        const actual = readTeslaPlan(tesla);
        for (const attempt of unconfirmed) {
            try {
                if (!isUsableSentTariff(attempt.sentContent)) continue;
                const sent = attempt.sentContent;
                const proposed = readTeslaPlan(sent);
                if (proposed.seasons.length === 0) continue;
                const matches = teslaPlansMatch(proposed.seasons, actual.seasons, {
                    eitherDaySpecific: proposed.daySpecific || actual.daySpecific,
                });
                if (matches) await syncRepo.confirmUnconfirmed(attempt.id);
            } catch (e: unknown) {
                console.warn(`[Import] Could not settle Sync to Tesla attempt ${attempt.id} for site ${siteId}`, e);
            }
        }
    } catch (e: unknown) {
        console.warn(`[Import] Could not settle the Sync to Tesla attempts for site ${siteId}`, e);
    }
}
