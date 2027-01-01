import { intervalSweep } from './interval-sweep';
import { Temporal } from '@js-temporal/polyfill';
import type {
    SmartShiftLoadTimingDTO,
    SmartShiftPlanningContextDTO,
    SmartShiftTariffSegmentDTO,
} from '@/features/load-planning/contracts';
import type { SolarForecastIntervalDTO } from '@/features/solar/contracts/forecast';
import { FORECAST_HORIZON_DAYS, HALF_HOUR_SECONDS } from './planning-units';

/**
 * Extends the tariff timeline out to `targetEndSec` if `timing.tariffTimeline` stops earlier
 * (e.g. 7-day lookahead), wrapping by 7-day cycles to preserve weekday/weekend structure.
 */
export function extendTariffTimeline(
    segments: readonly SmartShiftTariffSegmentDTO[],
    targetEndSec: number,
): SmartShiftTariffSegmentDTO[] {
    if (segments.length === 0) return [];
    const sorted = [...segments].sort((a, b) => a.start - b.start);
    const maxEnd = sorted[sorted.length - 1].end;
    if (maxEnd >= targetEndSec) return sorted;

    const weekSeconds = 7 * 86_400;
    const extended = [...sorted];
    const windowStart = Math.max(sorted[0].start, maxEnd - weekSeconds);
    const template = sorted.filter(s => s.end > windowStart);
    if (template.length === 0) return sorted;

    let shift = weekSeconds;
    while (maxEnd + shift - weekSeconds < targetEndSec && shift <= weekSeconds * 3) {
        for (const seg of template) {
            const start = Math.max(maxEnd + shift - weekSeconds, seg.start + shift);
            const end = Math.min(targetEndSec, seg.end + shift);
            if (end > start) {
                extended.push({ ...seg, start, end });
            }
        }
        shift += weekSeconds;
    }
    return extended.sort((a, b) => a.start - b.start);
}

export function bankKey(tariffName: string | undefined, periodKey: string): string {
    return `${tariffName || 'Unknown'}\u0000${periodKey}`;
}

/** Projects period net-export banks forward from `nowSec` using the household pattern and solar forecast. */
export function projectPeriodBanks(params: {
    timing: SmartShiftLoadTimingDTO;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    context: SmartShiftPlanningContextDTO | null;
    intervals: readonly SolarForecastIntervalDTO[] | null;
    nowSec: number;
    billingCycleEndSec: number;
    timeZone: string;
}): Map<string, number> {
    const banks = new Map<string, number>();
    const activeSeg = params.timeline.find(s => s.start <= params.nowSec && params.nowSec < s.end)
        ?? params.timeline[0];
    const activeTariffName = activeSeg?.tariffName || 'Unknown';
    for (const p of params.timing.pricingPeriods) {
        banks.set(bankKey(activeTariffName, p.name), p.cycleNetExportKwh);
    }
    for (const p of params.timing.periods) {
        const key = bankKey(activeTariffName, p.name);
        if (!banks.has(key)) banks.set(key, p.cycleNetExportKwh);
    }

    if (!params.context || params.context.slots.length === 0) return banks;

    const slotByMinute = new Map(params.context.slots.map(s => [s.localMinute, s]));
    const projectionEndSec = Math.min(
        params.billingCycleEndSec > params.nowSec ? params.billingCycleEndSec : params.nowSec + 7 * 86_400,
        params.nowSec + FORECAST_HORIZON_DAYS * 86_400,
    );

    // Integrate each span once. Solar, local usage slots and tariffs can change
    // at different times, including partway through the final billing slot.
    const intervals = params.intervals ?? [];
    const edges = new Set([params.nowSec, projectionEndSec]);
    for (const { periodStart, periodEnd } of intervals) {
        edges.add(periodStart);
        edges.add(periodEnd);
    }
    for (const { start, end } of params.timeline) {
        edges.add(start);
        edges.add(end);
    }
    const first = Math.ceil(params.nowSec / HALF_HOUR_SECONDS) * HALF_HOUR_SECONDS;
    for (let t = first; t < projectionEndSec; t += HALF_HOUR_SECONDS) edges.add(t);
    const times = [...edges].filter(t => t >= params.nowSec && t <= projectionEndSec).sort((a, b) => a - b);
    const tariffsAt = intervalSweep(params.timeline, row => row.start, row => row.end);
    const solarAt = intervalSweep(intervals, row => row.periodStart, row => row.periodEnd);
    for (let i = 0; i + 1 < times.length; i++) {
        const t = times[i];
        // Every start and end is an edge, so coverage is constant within this span.
        const [seg] = tariffsAt(t, times[i + 1]);
        if (!seg) continue;
        const zdt = Temporal.Instant.fromEpochMilliseconds(t * 1000).toZonedDateTimeISO(params.timeZone);
        const slot = slotByMinute.get(zdt.hour * 60 + Math.floor(zdt.minute / 30) * 30);
        if (!slot) continue;

        const [solar] = solarAt(t, times[i + 1]);
        const netExportKw = solar && slot.homeKw != null
            ? solar.powerKw - slot.homeKw - (slot.batteryNetChargeKw ?? 0)
            : slot.gridNetExportKw ?? 0;
        const key = bankKey(seg.tariffName, seg.periodKey);
        banks.set(key, (banks.get(key) ?? 0) + netExportKw * (times[i + 1] - t) / 3600);
    }

    return banks;
}
