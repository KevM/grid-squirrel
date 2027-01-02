import type { EnergyData, SiteWithTariffs } from '@/lib/db-types';
import { addDaysInSiteTimezone, getSiteMidnight } from '@/lib/date-utils';
import { deriveDayAttribution } from '@/lib/energy-history/day-attribution';
import type { EnergyHistoryReader } from '@/lib/energy-history/history-reader';
import { Schedule } from '@/lib/schedule';
import { SiteRepo } from '@/lib/site-repo';
import { TariffRepo } from '@/features/rate-plans/server/tariff-repo';
import type { BillOutlookHistory } from '../domain/bill-outlook-history';
import { buildBillOutlook } from '../domain/build-bill-outlook';
import { aggregateUsageByTOU, buildTariffLookupMaps, type UsageByTOUAggregationInputs } from '../domain/usage-buckets';
import type { CycleAggregateRow, UsageData } from '../domain/usage-types';

type BillingContext = Pick<UsageByTOUAggregationInputs, 'siteId' | 'schedule'> & {
    timezone: string;
    tariffs: SiteWithTariffs['tariffs'];
};

type UsageReader = Pick<EnergyHistoryReader, 'getCycleAggregates' | 'getCycleAggregatesAndCoverage' | 'getRawEnergyData'>;

// Historical aggregates end where raw samples begin, even for a future cycle.
function historyBoundary(start: Date, midnight: Date, end: Date) {
    return new Date(Math.max(+start, Math.min(+midnight, +end)));
}

export class UsageHistory {
    constructor(
        private readonly history: UsageReader,
        private readonly snapshots: Pick<EnergyHistoryReader, 'getBillingSnapshot'>,
    ) {}

    private async usageContext(siteId: string): Promise<BillingContext | null> {
        const site = await new SiteRepo().getSite(siteId);
        if (!site) return null;
        const { timezone, tariffs } = site;
        return { siteId, timezone, tariffs, schedule: new Schedule(tariffs, timezone) };
    }

    private async tariffLookups({ siteId, tariffs }: BillingContext) {
        // Name-resolution map must cover ALL tariff versions: historical EnergyData
        // rows keep an older version's tariff_id and would otherwise show 'Unknown'.
        // Historical aggregates retain their resolved rates; today uses Schedule.
        const tariffRepo = new TariffRepo();
        const [allVersions, allSchedules] = await Promise.all([
            tariffRepo.getTariffsForSite(siteId),
            tariffRepo.getSchedulesForSite(siteId),
        ]);
        return buildTariffLookupMaps(tariffs, allVersions, allSchedules);
    }

    private async readBillingThroughToday(
        context: BillingContext,
        start: Date, today: Date, cutoff: Date, includeHistoricalCoverage: boolean,
    ) {
        if (!this.snapshots.getBillingSnapshot || start > today || cutoff <= today) return null;
        const tariff = context.schedule.getTariffPeriod(today)?.tariff;
        if (!tariff) return null;
        const dayEnd = addDaysInSiteTimezone(today, 1, context.timezone);
        const { segments } = deriveDayAttribution(context.schedule, tariff.id, today, dayEnd);
        const snapshot = await this.snapshots.getBillingSnapshot(context.siteId, start, dayEnd,
            { start: today, cutoff, segments }, includeHistoricalCoverage);
        if (!snapshot) return null;

        const coverage = snapshot.coverage.find(day => day.first && day.first >= today);
        if (coverage?.first && coverage.last) {
            // Preserve the sample path's first-seen period order. A gap can hide the
            // first appearance of a period when that period occurs in multiple segments.
            const key = (tariffId: number, scheduleId: number | null) => `${tariffId}:${scheduleId}`;
            const order = new Map<string, number>();
            const first = (+coverage.first - +today) / 60000;
            const last = (+coverage.last - +today) / 60000;
            const hasGap = coverage.maxInteriorGapMs > 300000;
            for (const [index, segment] of segments.entries()) {
                if (segment.offset > last) break;
                if ((segments[index + 1]?.offset ?? Infinity) <= first) continue;
                const period = key(segment.tariffId, segment.scheduleId);
                if (order.has(period) && hasGap) return null;
                if (!order.has(period)) order.set(period, index);
            }
            const position = (row: CycleAggregateRow) => order.get(key(row.tariff_id, row.tariff_schedule_id)) ?? segments.length;
            snapshot.aggregates.sort((a, b) => +a.day - +b.day || (+a.day === +today ? position(a) - position(b) : 0));
        }
        return { snapshot, dayEnd };
    }

    /** Pass the already-read site-day samples to share a snapshot with mobile totals. */
    async getUsageByTOU(siteId: string, start: Date, end: Date, todayRows?: EnergyData[]): Promise<UsageData[]> {
        const current = await this.usageContext(siteId);
        if (!current) return [];
        const [maps, history] = await Promise.all([
            this.tariffLookups(current),
            this.usageHistory(current, start, end, todayRows),
        ]);
        return aggregateUsageByTOU({ ...current, ...maps, start, ...history });
    }

    private async usageHistory(
        context: BillingContext,
        start: Date, end: Date, todayRows?: EnergyData[],
    ) {
        const { siteId } = context;
        const todayStart = todayRows ? start : getSiteMidnight(new Date(), context.timezone);
        const splitPoint = historyBoundary(start, todayStart, end);
        if (!todayRows) {
            const projected = await this.readBillingThroughToday(context, start, todayStart, end, false);
            if (projected) return { priorAggregates: projected.snapshot.aggregates, todayRaw: [] };
        }

        // Fetch prior aggregates and today's raw data in parallel
        const [priorAggregates, todayRaw] = await Promise.all([
            this.history.getCycleAggregates(siteId, start, splitPoint),
            todayRows ?? this.history.getRawEnergyData(siteId, splitPoint, end)
        ]);

        return { priorAggregates, todayRaw };
    }

    private async outlookHistory(
        context: BillingContext, start: Date, end: Date,
    ) {
        const { siteId } = context;
        const now = new Date();
        const stop = new Date(Math.min(+now, +end));
        const today = getSiteMidnight(now, context.timezone);
        const split = historyBoundary(start, today, stop);
        const projected = await this.readBillingThroughToday(context, start, today, stop, true);
        const [prior, raw] = projected ? [projected.snapshot, []] : await Promise.all([
            start < split ? this.history.getCycleAggregatesAndCoverage(siteId, start, split, context.timezone)
                : Promise.resolve({ aggregates: [], coverage: [] }),
            split < stop ? this.history.getRawEnergyData(siteId, split, stop) : Promise.resolve([]),
        ]);
        return { prior, raw, split: projected?.dayEnd ?? split };
    }

    /** One bounded read for recorded bill history and the current total. No Tesla requests. */
    async getBillOutlook(siteId: string, start: Date, end: Date): Promise<{ usage: UsageData[]; outlook: BillOutlookHistory | null }> {
        const current = await this.usageContext(siteId);
        if (!current) return { usage: [], outlook: null };
        // History needs today's schedule. Older tariff names are only needed at aggregation.
        const [maps, { prior, raw, split }] = await Promise.all([
            this.tariffLookups(current),
            this.outlookHistory(current, start, end),
        ]);
        const context = { ...current, ...maps };
        const usage = aggregateUsageByTOU({ ...context, start, priorAggregates: prior.aggregates, todayRaw: raw });
        const last = Math.max(...prior.coverage.flatMap(day => day.last ? [+day.last] : []), ...raw.map(row => +row.timestamp));
        const outlook = buildBillOutlook({
            ...context,
            start,
            end,
            priorAggregates: prior.aggregates,
            todayRaw: raw,
            coverage: prior.coverage,
            split,
            lastTimestampMs: last,
        });
        return { usage, outlook };
    }

    /**
     * Returns both billing-cycle totals and today's totals in a single call,
     * keyed by TOU period name (via getUsageByTOU). Used by the live detail
     * page to compute marginal cost per period and show today's contribution.
     */
    async getCycleAndTodayTotals(
        siteId: string,
        cycleStart: Date,
        todayStart: Date,
        end: Date,
        /** Today's raw samples already read from `start`; reused when they cover the range needed here. */
        todayRows?: { start: Date; rows: EnergyData[] }
    ): Promise<{ cycle: UsageData[]; today: UsageData[] }> {
        const current = await this.usageContext(siteId);
        if (!current) return { cycle: [], today: [] };
        const context = { ...current, ...await this.tariffLookups(current) };
        const midnight = getSiteMidnight(new Date(), context.timezone);
        const cycleSplit = historyBoundary(cycleStart, midnight, end);
        const todaySplit = historyBoundary(todayStart, midnight, end);
        const prior = (start: Date, split: Date) => start < split
            ? this.history.getCycleAggregates(siteId, start, split)
            : Promise.resolve([]);
        const cyclePrior = prior(cycleStart, cycleSplit);
        const todayPrior = +todayStart === +cycleStart ? cyclePrior : prior(todayStart, todaySplit);
        const rawStart = new Date(Math.min(+cycleSplit, +todaySplit));
        const [cycleAggregates, todayAggregates, raw] = await Promise.all([
            cyclePrior,
            todayPrior,
            rawStart >= end ? [] : todayRows && todayRows.start <= rawStart
                ? todayRows.rows
                : this.history.getRawEnergyData(siteId, rawStart, end),
        ]);

        // Net each window independently. A cycle credit cannot price today's usage.
        const price = (start: Date, split: Date, priorAggregates: CycleAggregateRow[]) =>
            aggregateUsageByTOU({
                ...context, start, priorAggregates,
                todayRaw: raw.filter(row => row.timestamp >= split && row.timestamp < end),
            });
        return {
            cycle: price(cycleStart, cycleSplit, cycleAggregates),
            today: price(todayStart, todaySplit, todayAggregates),
        };
    }
}
