import type { SiteWithTariffs } from '@/lib/db';
import { formatSiteDate, getSiteTodayMidnight, safeParseSiteLocalDateToMidnight } from '@/lib/date-utils';
import type { EnergyRepo, UsageData } from '@/lib/energy-repo';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import type { MobileBillOutlook } from '@/lib/mobile-dashboard-contract';
import { readMobileHistoryRevision } from '@/lib/mobile-history-revision';
import { timePageStage } from '@/lib/observability';
import { readProjectionSchedule } from '@/lib/projection-schedule';
import { Schedule } from '@/lib/schedule';
import type { EnergySiteInfo } from '@/lib/tesla-fleet-contract';
import { getCurrentCycleStart, getNextCycleStart } from '../domain/billing-cycle';
import { buildMobileBillOutlook } from '../domain/mobile-bill-summary';
import { billCurrencySymbol, billNavigation } from '../presentation/bill-navigation';
import { readBillingAvailability } from './billing-availability';

interface Options {
    includeUsage: boolean;
    energyRepo?: Pick<EnergyRepo, 'getUsageByTOU'> & Partial<Pick<EnergyRepo, 'getBillOutlook'>>;
    readHistoryRevision?: (siteId: string, start: Date, end: Date) => Promise<string>;
}

interface BillReadings {
    usage: UsageData[] | null;
    outlook: MobileBillOutlook | null;
    billingStatus: 'complete' | 'incomplete-attribution';
    historyRevision: string | null;
    activeTariffId?: number;
    activeTouName?: string;
}

async function readBill(site: SiteWithTariffs, start: Date, end: Date, current: boolean, options: Options): Promise<BillReadings> {
    const result: BillReadings = { usage: null, outlook: null, billingStatus: 'complete', historyRevision: null };
    if (!options.includeUsage) return result;

    // Read the revision first. A concurrent write can then cost a refresh but cannot go unnoticed.
    const siteId = site.id;
    try {
        result.historyRevision = await timePageStage('historyRevisionMs', async () => options.readHistoryRevision
            ? options.readHistoryRevision(siteId, start, end)
            : (await readMobileHistoryRevision(siteId, start, end)).revision);
    } catch (error) {
        console.warn(`[Billing] history revision unavailable for ${siteId}:`, error);
    }

    const repo = options.energyRepo ?? createEnergyRepo(site.timezone);
    const getOutlook = repo.getBillOutlook?.bind(repo);
    if (current && getOutlook) {
        const [billing, projection] = await Promise.all([
            timePageStage('usageMs', () => readBillingAvailability(() => getOutlook(siteId, start, end), { usage: [], outlook: null })),
            timePageStage('projectionScheduleMs', () => readProjectionSchedule(site, start, end)),
        ]);
        result.usage = billing.value.usage;
        result.billingStatus = billing.status;
        if (billing.status === 'complete' && billing.value.outlook) {
            result.outlook = buildMobileBillOutlook(billing.value.outlook, projection.schedule, end, new Date());
        }
    } else {
        result.usage = await timePageStage('usageMs', () => repo.getUsageByTOU(siteId, start, end));
    }

    if (site.tariffs?.length) {
        const period = new Schedule(site.tariffs, site.timezone).getTariffPeriod(new Date());
        result.activeTariffId = period?.tariff.id;
        result.activeTouName = period?.schedule.name || undefined;
    }
    return result;
}

/** The site service has already authorized the request and recovered any missing site configuration. */
export async function loadSiteBilling(site: SiteWithTariffs, queryDate: string | undefined, options: Options) {
    const today = getSiteTodayMidnight(site.timezone);
    const selected = queryDate ? safeParseSiteLocalDateToMidnight(queryDate, site.timezone) : null;
    const refDate = selected ?? today;
    const billingDay = site.billing_start_day || 1;
    const start = getCurrentCycleStart(billingDay, refDate, site.timezone);
    const end = getNextCycleStart(billingDay, start, site.timezone);
    const isCurrentPeriod = today >= start && today < end;
    const info = site.json as EnergySiteInfo | null;
    return {
        site, billingDay, start, end, refDate, isCurrentPeriod,
        dateStr: formatSiteDate(refDate, site.timezone),
        currencySymbol: billCurrencySymbol(info?.tariff_content_v2?.currency),
        ...billNavigation(start, end, billingDay, site.timezone),
        ...await readBill(site, start, end, isCurrentPeriod, options),
    };
}

export type SiteBillingData = Awaited<ReturnType<typeof loadSiteBilling>>;
