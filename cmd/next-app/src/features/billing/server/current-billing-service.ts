import { readBillingAvailability } from './billing-availability';
import type { UsageData } from '@/lib/energy-repo';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { SiteRepo } from '@/lib/site-repo';
import { getCurrentCycleStart, getNextCycleStart } from '../domain/billing-cycle';
import {
    MOBILE_DASHBOARD_CONTRACT_VERSION,
    type MobileBillSummary,
} from '@/lib/mobile-dashboard-contract';
import { buildMobileBillOutlook, buildBillLoadTiming, buildMobileLoadTiming, loadTimingHorizonEnd, summarizeBillUsage, TIMELINE_LOOKBACK_MS } from '../domain/mobile-bill-summary';
import { readProjectionSchedule, readProjectionTariffIds } from '@/lib/projection-schedule';
import { matchesMobileBillConfiguration, readCurrentMobileSite, readMobileBillConfiguration, readMobileBillRevision } from './mobile-bill-revision';
import { readMobileHistoryRevision } from '@/lib/mobile-history-revision';
import { getSiteReattributionStatus } from '@/features/rate-plans/server/tariff-reattribution';
import { refreshTodayData } from '@/lib/today-refresh';
import { logEvent } from '@/lib/observability';

const BILLING_STALE_AFTER_MS = 60 * 60 * 1000;
const BILLING_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

type CurrentBillingResult =
    | { status: 'not-found' }
    | { status: 'unchanged'; revision: string; energyDataThrough: Date | null }
    | { status: 'current'; summary: MobileBillSummary; tariffVersions?: ReadonlyMap<string, number | undefined>; revision?: string; energyDataThrough: Date | null };

type CurrentBillingInternalResult =
    | { status: 'not-found' }
    | { status: 'unchanged'; revision: string; energyDataThrough: Date | null }
    | { status: 'current'; summary: MobileBillSummary; usage: UsageData[]; tariffVersions: ReadonlyMap<string, number | undefined>; revision?: string; energyDataThrough: Date | null };

interface BillingOptions {
    includeOutlook?: boolean;
    includeLoadTimingTimeline?: boolean;
    loadTimingHorizonDays?: number;
    acceptRevision?: (revision: string, energyDataThrough?: Date | null) => boolean;
    refreshStale?: boolean;
    /** Current render only. Never reuse preview prices or a snapshot from another cycle. */
    cycleUsage?: {
        siteId: string;
        timezone: string;
        start: Date;
        end: Date;
        usage: UsageData[];
        observedThrough: string;
    };
}

async function readCurrentBillingInternal(siteId: string, {
    includeOutlook = false,
    includeLoadTimingTimeline = true,
    loadTimingHorizonDays,
    acceptRevision,
    refreshStale = false,
    cycleUsage,
}: BillingOptions): Promise<CurrentBillingInternalResult> {
    const siteRepo = new SiteRepo();
    const { site, config: currentConfig } = acceptRevision !== undefined
        ? await readCurrentMobileSite(siteRepo, siteId)
        : { site: await siteRepo.getSite(siteId), config: null };
    if (!site) return { status: 'not-found' };

    const energyRepo = createEnergyRepo(site.timezone);
    let energyDataThrough: Date | null | undefined;
    if (refreshStale) {
        energyDataThrough = await energyRepo.getLatestTimestamp(siteId);
        if (!energyDataThrough || Date.now() - +energyDataThrough > BILLING_STALE_AFTER_MS) {
            const ageMs = energyDataThrough ? Date.now() - +energyDataThrough : null;
            const refresh = await refreshTodayData(siteId, { minIntervalMs: BILLING_REFRESH_INTERVAL_MS });
            logEvent('info', 'integration.billing.refresh', { status: refresh.status, ageMs });
            energyDataThrough = await energyRepo.getLatestTimestamp(siteId);
        }
    }
    const now = new Date();
    const billingDay = site.billing_start_day || 1;
    const cycleStart = getCurrentCycleStart(billingDay, now, site.timezone);
    const cycleEnd = getNextCycleStart(billingDay, cycleStart, site.timezone);
    // EV planning still needs its own forward schedule, which can extend past the bill.
    const snapshot = !includeOutlook && !refreshStale && !acceptRevision
        && cycleUsage?.siteId === siteId && cycleUsage.timezone === site.timezone
        && +cycleUsage.start === +cycleStart && +cycleUsage.end === +cycleEnd
        ? cycleUsage : undefined;
    const readInputs = (reattribution?: Awaited<ReturnType<typeof getSiteReattributionStatus>>) => Promise.all([
        readBillingAvailability(async () => includeOutlook
            ? energyRepo.getBillOutlook(siteId, cycleStart, cycleEnd)
            : { usage: snapshot?.usage ?? await energyRepo.getUsageByTOU(siteId, cycleStart, cycleEnd), outlook: null },
            { usage: [], outlook: null }),
        currentConfig ? Promise.resolve(currentConfig.currency) : siteRepo.getSiteCurrencyCode(siteId),
        energyDataThrough === undefined ? energyRepo.getLatestTimestamp(siteId) : Promise.resolve(energyDataThrough),
        reattribution === undefined ? getSiteReattributionStatus(siteId) : Promise.resolve(reattribution),
    ]);

    // Every caller's load timing walks days ahead, so each needs the plans in effect then, and
    // its revision must change when a future plan is edited.
    const [projection, beforeReattribution, beforeHistory, planningInputs] = await Promise.all([
        readProjectionSchedule(
            site,
            new Date(Math.min(includeOutlook ? +cycleStart : +now, +now - TIMELINE_LOOKBACK_MS)),
            loadTimingHorizonEnd(now, cycleEnd, Boolean(currentConfig), loadTimingHorizonDays),
        ),
        currentConfig ? getSiteReattributionStatus(siteId) : Promise.resolve(undefined),
        currentConfig ? readMobileHistoryRevision(siteId, cycleStart, cycleEnd) : Promise.resolve(undefined),
        // Planning has no conditional response. Mobile validators must run before any usage reads.
        !acceptRevision && !refreshStale && !includeOutlook ? readInputs() : undefined,
    ]);
    const schedule = projection.schedule;
    const before = currentConfig
        ? await readMobileBillRevision(site, currentConfig, schedule, cycleStart, cycleEnd, now, includeOutlook,
            beforeReattribution, projection.selections, beforeHistory)
        : null;
    if (before && acceptRevision?.(before, energyDataThrough)) {
        return { status: 'unchanged', revision: before, energyDataThrough: energyDataThrough ?? null };
    }
    const [billing, currencyCode, latest, fetchedReattribution] = planningInputs ?? await readInputs(beforeReattribution);
    let tariffReattribution = fetchedReattribution;
    let revision: string | undefined;
    if (before && billing.status === 'complete') {
        try {
            const [afterConfig, afterReattribution, afterSelections, afterHistory] = await Promise.all([
                readMobileBillConfiguration(siteId),
                getSiteReattributionStatus(siteId),
                readProjectionTariffIds(site, projection.dates),
                readMobileHistoryRevision(siteId, cycleStart, cycleEnd),
            ]);
            tariffReattribution = afterReattribution;
            const after = afterConfig && matchesMobileBillConfiguration(site, afterConfig)
                ? await readMobileBillRevision(site, afterConfig, schedule, cycleStart, cycleEnd, now, includeOutlook,
                    afterReattribution, afterSelections, afterHistory)
                : null;
            // A writer may commit between the validator read and billing.
            // In that case the response must not authorize later reuse.
            if (before === after) revision = before;
        } catch (error) {
            // The bill is still usable; only its later reuse is lost.
            console.warn('[current-billing] revision check failed:', error);
        }
    }
    const usage = billing.value.usage;
    // Keep the advertised watermark aligned with the usage snapshot so a concurrent import
    // finishing after usage but before `getLatestTimestamp` cannot hide samples from delta merges.
    const watermark = billing.value.outlook?.observedThrough ?? snapshot?.observedThrough;
    const observedThrough = watermark ? new Date(watermark) : null;
    // `buildBillOutlook` reports exclusive `lastSample + 5m`; convert to inclusive last-sample watermark.
    const inclusiveObservedThrough = observedThrough && Number.isFinite(+observedThrough)
        ? new Date(+observedThrough - 300_000)
        : null;
    const effectiveThrough = inclusiveObservedThrough
        ? (latest && +latest < +inclusiveObservedThrough ? latest : inclusiveObservedThrough)
        : latest;
    const { estimatedCost, periods } = summarizeBillUsage(usage);
    const timingParams = { schedule, usage, now, timezone: site.timezone };
    let loadTiming: MobileBillSummary['loadTiming'] = null;
    if (billing.status === 'complete') {
        loadTiming = includeLoadTimingTimeline
            ? buildMobileLoadTiming({
                ...timingParams,
                cycleEnd,
                energyDataThrough: effectiveThrough,
                hasRevision: includeOutlook && Boolean(revision),
                lookaheadDays: loadTimingHorizonDays,
            })
            : buildBillLoadTiming(timingParams);
    }

    const summary: MobileBillSummary = {
        version: MOBILE_DASHBOARD_CONTRACT_VERSION,
        ...(includeOutlook && revision ? { revision } : {}),
        site: { id: site.id, name: site.name, timezone: site.timezone },
        currentBill: {
            status: billing.status,
            estimatedCost,
            currency: currencyCode || 'USD',
            cycleStart: cycleStart.toISOString(),
            cycleEnd: cycleEnd.toISOString(),
            periods,
        },
        loadTiming,
        ...(tariffReattribution ? { tariffReattribution } : {}),
        ...(includeOutlook ? { outlook: billing.status === 'complete' && billing.value.outlook
            ? buildMobileBillOutlook(billing.value.outlook, schedule, cycleEnd, now)
            : null } : {}),
        sources: {
            calculatedAt: now.toISOString(),
            energyDataThrough: effectiveThrough?.toISOString() ?? null,
        },
    };
    return { status: 'current', summary, usage, revision, energyDataThrough: effectiveThrough,
        tariffVersions: projection.selections };
}

export async function readCurrentBilling(siteId: string, options: BillingOptions): Promise<CurrentBillingResult> {
    const result = await readCurrentBillingInternal(siteId, options);
    if (result.status !== 'current') return result;
    return {
        status: 'current',
        summary: result.summary,
        // Internal planning input only. Never add tariff IDs to the mobile summary.
        tariffVersions: result.tariffVersions,
        revision: result.revision,
        energyDataThrough: result.energyDataThrough,
    };
}

/**
 * Internal SSR helper so `/site/[id]` can obtain `{ summary, usage }` from
 * `EnergyRepo.getBillOutlook` in one bounded DB read.
 */
export async function readCurrentBillingWithUsage(siteId: string): Promise<
    | { status: 'not-found' }
    | { status: 'current'; summary: MobileBillSummary; usage: UsageData[]; energyDataThrough: Date | null }
> {
    const result = await readCurrentBillingInternal(siteId, {
        includeOutlook: true,
        includeLoadTimingTimeline: false,
    });
    if (result.status !== 'current') return { status: 'not-found' };
    return {
        status: 'current',
        summary: result.summary,
        usage: result.usage,
        energyDataThrough: result.energyDataThrough,
    };
}
