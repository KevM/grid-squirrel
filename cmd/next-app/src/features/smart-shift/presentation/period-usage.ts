import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { SmartShiftBalanceLaneDTO, SmartShiftLoadTimingDTO } from '@/features/load-planning/contracts';
import { type SmartShiftChoiceID, type SmartShiftPeriodRow } from './presentation-model';
import { formatTouName } from '@/lib/format-utils';
import { balanceLabel } from './labels';

export interface Draw {
    key: string;
    kwh: number;
    fromBank: number;
    bankWithoutRun: number | null;
}

// Draws arrive in timeline order. Keep the first period on ties and preserve
// that order for the cost breakdown, even when a later period draws more.
export function summarizeDraws(draws: Draw[]) {
    let largest: Draw | undefined;
    let total = 0;
    let covered = 0;
    const byPeriod = new Map<string, Draw>();
    for (const draw of draws) {
        if (!largest || draw.kwh > largest.kwh) largest = draw;
        total += draw.kwh;
        covered += draw.fromBank;
        byPeriod.set(draw.key, draw);
    }
    return { draws, largest, total, covered, byPeriod };
}

export type RunUsage = ReturnType<typeof summarizeDraws>;

function hoursByPeriod(startSec: number, endSec: number, timing: SmartShiftLoadTimingDTO): Array<{ key: string; hours: number }> {
    const hours = new Map<string, number>();
    for (const segment of timing.tariffTimeline) {
        if (segment.start < endSec && segment.end > startSec) {
            const overlap = (Math.min(segment.end, endSec) - Math.max(segment.start, startSec)) / 3600;
            hours.set(segment.periodKey, (hours.get(segment.periodKey) ?? 0) + overlap);
        }
    }
    return Array.from(hours, ([key, hours]) => ({ key, hours }));
}

export function computeDraws(
    startSec: number,
    endSec: number,
    job: SiteLoadProfile,
    timing: SmartShiftLoadTimingDTO,
    lanes: ReadonlyMap<string, SmartShiftBalanceLaneDTO>,
    laneEnd: (lane: SmartShiftBalanceLaneDTO) => number,
): Draw[] {
    const hours = (endSec - startSec) / 3600;
    if (hours <= 0 || job.energyKwh <= 0) return [];
    const powerKw = job.energyKwh / hours;
    return hoursByPeriod(startSec, endSec, timing).map(({ key, hours: periodHours }) => {
        const drawn = powerKw * periodHours;
        const lane = lanes.get(key);
        const bank = lane ? laneEnd(lane) + drawn : null;
        return {
            key,
            kwh: drawn,
            fromBank: bank !== null ? Math.min(drawn, Math.max(bank, 0)) : 0,
            bankWithoutRun: bank,
        };
    });
}

export const runKwh = (lane: SmartShiftBalanceLaneDTO, id: SmartShiftChoiceID): number => {
    const end = id === 'now' ? lane.projectedAfterStartNowKwh : lane.projectedAfterRecommendedKwh;
    return Math.max(lane.projectedKwh - end, 0);
};

function firstByKey<T>(items: readonly T[], keyOf: (item: T) => string) {
    const index = new Map<string, T>();
    for (const item of items) {
        const key = keyOf(item);
        if (!index.has(key)) index.set(key, item);
    }
    return index;
}

/** Cost uses the first source rate. Display names and run order follow actual time. */
export function periodIndex(source: SmartShiftLoadTimingDTO, balances: SmartShiftBalanceLaneDTO[], currency: string) {
    const timing = { ...source, tariffTimeline: [...source.tariffTimeline].sort((a, b) => a.start - b.start) };
    const lanes = firstByKey(balances, lane => lane.periodKey);
    const segments = firstByKey(source.tariffTimeline, segment => segment.periodKey);
    const prices = firstByKey(source.pricingPeriods, period => period.name);
    const titles = new Map<string, string>();
    const order = new Map<string, number>();
    for (const { periodKey, name } of timing.tariffTimeline) {
        if (order.has(periodKey)) continue;
        order.set(periodKey, order.size);
        titles.set(periodKey, formatTouName(name));
    }
    const nameOf = (key: string) => titles.get(key) ?? formatTouName(key);
    const formatter = new Intl.NumberFormat('en-US', {
        style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 4,
    });
    const formatted = new Map<number, string>();
    function formatRate(value: number) {
        const cached = formatted.get(value);
        if (cached !== undefined) return cached;
        const text = `${formatter.format(value)}/kWh`;
        formatted.set(value, text);
        return text;
    }
    function rateValue(key: string, sell: boolean) {
        const rate = segments.get(key) ?? prices.get(key);
        return rate ? (sell ? rate.sellRate : rate.buyRate) : null;
    }
    function rateText(key: string, sell: boolean) {
        const value = rateValue(key, sell);
        return value === null ? '—' : formatRate(value);
    }
    const rows: SmartShiftPeriodRow[] = [...source.pricingPeriods]
        .sort((a, b) => (order.get(a.name) ?? order.size) - (order.get(b.name) ?? order.size))
        .map(period => ({
            name: nameOf(period.name),
            buy: formatRate(period.buyRate),
            sell: formatRate(period.sellRate),
            balance: source.hasCycleData ? balanceLabel(period.cycleNetExportKwh) : 'No bank yet',
        }));
    return { timing, lanes, rows, nameOf, rateValue, rateText };
}
