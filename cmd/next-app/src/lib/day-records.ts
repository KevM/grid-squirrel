import { embeddedRules } from './embedded-rules';
import artifact from './day-totals.generated.json';
import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from './date-utils';
import { flowSlots } from './energy-flow-slots';
import type { DayRecordStatus } from './energy-history/day-attribution';
import type { EnergyHistoryDay } from './energy-history/compact-history-store';

/** Per-day energy totals in Wh, with the sign rules of `rollupDay`: import/export from grid, charge/discharge from battery. */
export interface DayEnergyTotals { solarWh: number; loadWh: number; importWh: number; exportWh: number; chargeWh: number; dischargeWh: number }

/** Off-grid sample that does not fall on a 5-minute slot boundary. */
export interface ExtraDaySampleJson {
    timestamp: string;
    solarWh: number;
    loadWh: number;
    gridWh: number;
    batteryWh: number;
    batterySoc: number | null;
}

export type DayRecordJson = {
    day: string; dayStart: string; status: DayRecordStatus | 'missing'; final: boolean; fetchedAt: string | null;
} & Partial<ReturnType<typeof flowSlots>> & {
    totals?: DayEnergyTotals;
    extraSamples?: ExtraDaySampleJson[];
};

const SLOT_MS = 300_000;
const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function offGridSamples(day: EnergyHistoryDay): ExtraDaySampleJson[] | undefined {
    const extras: ExtraDaySampleJson[] = [];
    for (const sample of day.samples) {
        const offset = +sample.timestamp - +day.dayStart;
        if (offset >= 0 && offset % SLOT_MS === 0 && offset / SLOT_MS < day.expectedSlots) continue;
        extras.push({
            timestamp: sample.timestamp.toISOString(),
            solarWh: round1(sample.solarWh),
            loadWh: round2(sample.loadWh),
            gridWh: round2(sample.gridWh),
            batteryWh: round2(sample.batteryWh),
            batterySoc: sample.batterySoc === null ? null : round1(sample.batterySoc),
        });
    }
    return extras.length > 0 ? extras : undefined;
}

const energy = embeddedRules<{
    memory: WebAssembly.Memory;
    __heap_base: WebAssembly.Global;
    accumulate(ptr: number, count: number): void;
}>(artifact);

// Reuse one bounded buffer per worker. A normal day (including DST) fits in one call.
const offset = Number(energy.__heap_base.value);
const batchSize = 512;
const words = 6 + batchSize * 4;
if (energy.memory.buffer.byteLength < offset + words * 8) energy.memory.grow(1);
const buffer = new Float64Array(energy.memory.buffer, offset, words);

/** Include off-grid samples and round only after every batch has contributed. */
export function dayTotals({ samples }: EnergyHistoryDay): DayEnergyTotals {
    buffer.fill(0, 0, 6);
    for (let start = 0; start < samples.length; start += batchSize) {
        const count = Math.min(batchSize, samples.length - start);
        let slot = 6;
        for (let i = 0; i < count; i++) {
            const sample = samples[start + i];
            buffer[slot++] = sample.solarWh;
            buffer[slot++] = sample.loadWh;
            buffer[slot++] = sample.gridWh;
            buffer[slot++] = sample.batteryWh;
        }
        energy.accumulate(offset, count);
    }
    return {
        solarWh: round1(buffer[0]), loadWh: round1(buffer[1]),
        importWh: round1(buffer[2]), exportWh: round1(buffer[3]),
        chargeWh: round1(buffer[4]), dischargeWh: round1(buffer[5]),
    };
}

/**
 * A day is final once its answer cannot change: `complete` and `gapped` days, and an `empty`
 * day whose Tesla answer is settled. `open` days are still filling.
 */
export function dayIsFinal(day: Pick<EnergyHistoryDay, 'status' | 'dayStart'>, settledEmptyStarts: ReadonlySet<number>): boolean {
    if (day.status === 'complete' || day.status === 'gapped') return true;
    if (day.status === 'empty') return settledEmptyStarts.has(+day.dayStart);
    return false;
}

/** The JSON for one stored day: its flow slots, `final` and `totals`. */
export function dayRecordJson(day: EnergyHistoryDay, timeZone: string, settledEmptyStarts: ReadonlySet<number>): DayRecordJson {
    const extraSamples = offGridSamples(day);
    return {
        day: formatSiteDate(day.dayStart, timeZone),
        dayStart: day.dayStart.toISOString(),
        status: day.status,
        final: dayIsFinal(day, settledEmptyStarts),
        fetchedAt: day.fetchedAt?.toISOString() ?? null,
        ...flowSlots(day),
        totals: dayTotals(day),
        ...(extraSamples ? { extraSamples } : {}),
    };
}

/** Every site-local date in [fromDay, throughDay] (YYYY-MM-DD, inclusive): the stored day's JSON, or a `missing` entry. */
export function withMissingDays(stored: DayRecordJson[], fromDay: string, throughDay: string, timeZone: string): DayRecordJson[] {
    const byDay = new Map(stored.map(record => [record.day, record]));
    const result: DayRecordJson[] = [];
    const last = Temporal.PlainDate.from(throughDay);
    for (let date = Temporal.PlainDate.from(fromDay); Temporal.PlainDate.compare(date, last) <= 0; date = date.add({ days: 1 })) {
        const day = date.toString();
        result.push(byDay.get(day) ?? {
            day,
            dayStart: parseSiteLocalDateToMidnight(day, timeZone).toISOString(),
            status: 'missing',
            final: false,
            fetchedAt: null,
        });
    }
    return result;
}
