import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';
import { memberDevices } from '@/features/trmnl/server/trmnl-devices';
import { TrmnlService } from '@/features/trmnl/server/trmnl-service';
import type { SiteSettingsSection } from '@/lib/site-settings';
import { UserRepo } from '@/lib/user-repo';

/** Called after site access succeeds. Only Connections and Billing need the viewer. */
export async function loadSettingsSection(
    siteId: string,
    section: SiteSettingsSection | null,
    getMemberId: () => Promise<string | undefined>,
) {
    const empty = { memberEmails: [], devices: [], tariffTimeline: null };
    switch (section) {
        case 'people':
            return { ...empty, memberEmails: await new UserRepo().getSiteMemberEmails(siteId) };
        case 'billing': {
            const memberId = await getMemberId();
            return { ...empty, tariffTimeline: await new TariffTimelineRepo().getTimeline(siteId, memberId ?? null) };
        }
        case 'connections': {
            const [rows, memberId] = await Promise.all([
                new TrmnlService().getInstallationsBySiteId(siteId, { includeTokens: false }),
                getMemberId(),
            ]);
            return { ...empty, devices: memberDevices(rows, memberId) };
        }
        default:
            return empty;
    }
}
