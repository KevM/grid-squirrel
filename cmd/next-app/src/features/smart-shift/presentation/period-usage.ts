import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { SmartShiftBalanceLaneDTO, SmartShiftLoadTimingDTO } from '@/features/load-planning/contracts';
import { type SmartShiftChoiceID, type SmartShiftPeriodRow } from './presentation-model';
import { formatSmartShiftRate, balanceLabel, periodTitle } from './labels';

export interface Draw {
    key: string;
    kwh: number;
    fromBank: number;
    bankWithoutRun: number | null;
}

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
    lanes: SmartShiftBalanceLaneDTO[],
    laneEnd: (lane: SmartShiftBalanceLaneDTO) => number,
): Draw[] {
    const hours = (endSec - startSec) / 3600;
    if (hours <= 0 || job.energyKwh <= 0) return [];
    const powerKw = job.energyKwh / hours;
    return hoursByPeriod(startSec, endSec, timing).map(({ key, hours: periodHours }) => {
        const drawn = powerKw * periodHours;
        const lane = lanes.find(l => l.periodKey === key);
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

export function periodRates(timing: SmartShiftLoadTimingDTO, currencyCode: string) {
    const rateValue = (key: string, sell: boolean): number | null => {
        const seg = timing.tariffTimeline.find(s => s.periodKey === key);
        if (seg) return sell ? seg.sellRate : seg.buyRate;
        const p = timing.pricingPeriods.find(item => item.name === key);
        return p ? (sell ? p.sellRate : p.buyRate) : null;
    };
    const rateText = (key: string, sell: boolean) => {
        const val = rateValue(key, sell);
        return val === null ? '—' : formatSmartShiftRate(val, currencyCode);
    };
    return { rateValue, rateText };
}

export function buildPeriodRows(
    timing: SmartShiftLoadTimingDTO,
    currencyCode: string,
): SmartShiftPeriodRow[] {
    const order = new Map<string, number>();
    for (const { periodKey } of timing.tariffTimeline) {
        if (!order.has(periodKey)) order.set(periodKey, order.size);
    }
    const ordered = [...timing.pricingPeriods].sort((a, b) =>
        (order.get(a.name) ?? order.size) - (order.get(b.name) ?? order.size),
    );

    return ordered.map(period => ({
        name: periodTitle(period.name, timing),
        buy: formatSmartShiftRate(period.buyRate, currencyCode),
        sell: formatSmartShiftRate(period.sellRate, currencyCode),
        balance: timing.hasCycleData ? balanceLabel(period.cycleNetExportKwh) : 'No bank yet',
    }));
}
