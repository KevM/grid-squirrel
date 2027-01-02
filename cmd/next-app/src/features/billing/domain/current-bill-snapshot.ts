import { MOBILE_DASHBOARD_CONTRACT_VERSION, type MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import type { Schedule } from '@/lib/schedule';
import type { UsageData } from './usage-types';
import type { BillOutlookHistory } from './bill-outlook-history';
import { buildMobileBillOutlook, buildBillLoadTiming, buildMobileLoadTiming, summarizeBillUsage } from './mobile-bill-summary';

interface BillSnapshotInput {
    site: MobileBillSummary['site'];
    now: Date;
    cycleStart: Date;
    cycleEnd: Date;
    schedule: Schedule;
    usage: UsageData[];
    status: NonNullable<MobileBillSummary['currentBill']['status']>;
    currencyCode: string | null;
    latest: Date | null;
    observedThrough?: string;
    outlook: BillOutlookHistory | null;
    tariffReattribution: MobileBillSummary['tariffReattribution'];
    revision?: string;
    includeOutlook: boolean;
    includeLoadTimingTimeline: boolean;
    loadTimingHorizonDays?: number;
}

// The outlook ends five minutes after its last sample. A concurrent import may
// advance the latest timestamp, but cannot extend the usage we actually read.
export function lastIncludedSample(latest: Date | null, observedThrough?: string) {
    if (!observedThrough) return latest;
    const end = Date.parse(observedThrough);
    if (!Number.isFinite(end)) return latest;
    const sample = new Date(end - 300_000);
    return latest && +latest < +sample ? latest : sample;
}

export function buildCurrentBillSnapshot({
    site, now, cycleStart, cycleEnd, schedule, usage, status, currencyCode, latest,
    observedThrough, outlook, tariffReattribution, revision, includeOutlook,
    includeLoadTimingTimeline, loadTimingHorizonDays,
}: BillSnapshotInput) {
    const energyDataThrough = lastIncludedSample(latest, outlook?.observedThrough ?? observedThrough);
    const { estimatedCost, periods } = summarizeBillUsage(usage);
    const timingParams = { schedule, usage, now, timezone: site.timezone };
    let loadTiming: MobileBillSummary['loadTiming'] = null;
    if (status === 'complete') {
        loadTiming = includeLoadTimingTimeline
            ? buildMobileLoadTiming({
                ...timingParams,
                cycleEnd,
                energyDataThrough: energyDataThrough,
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
            status: status,
            estimatedCost,
            currency: currencyCode || 'USD',
            cycleStart: cycleStart.toISOString(),
            cycleEnd: cycleEnd.toISOString(),
            periods,
        },
        loadTiming,
        ...(tariffReattribution ? { tariffReattribution } : {}),
        ...(includeOutlook ? { outlook: status === 'complete' && outlook
            ? buildMobileBillOutlook(outlook, schedule, cycleEnd, now)
            : null } : {}),
        sources: {
            calculatedAt: now.toISOString(),
            energyDataThrough: energyDataThrough?.toISOString() ?? null,
        },
    };
    return { summary, energyDataThrough };
}
