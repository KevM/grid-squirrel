import type { DayEnergyTotals, DayRecordJson } from '@/lib/day-records';
import { energyToAveragePower } from '@/lib/energy-utils';
import type { HistoryDisplayMode } from './history-days-urls';

export interface HistoryPowerPoint {
    timestamp: Date | string;
    powerWatts: number;
    solarWatts?: number;
    batteryWatts?: number;
    gridWatts?: number;
    batterySoc?: number | null;
}

const SLOT_MS = 5 * 60 * 1000;

function roundTenths(value: number): number {
    return Math.round(value * 10) / 10;
}

function browserDayBoundsMs(date: string): { startMs: number; endMs: number } | null {
    const parts = date.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    const [y, m, d] = parts;
    return {
        startMs: new Date(y, m - 1, d, 0, 0, 0, 0).getTime(),
        endMs: new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime(),
    };
}

export function mapDaysToHistoryView(
    days: DayRecordJson[],
    date: string,
    displayMode: HistoryDisplayMode,
): { points: HistoryPowerPoint[]; status: DayRecordJson['status'] | null; totals: DayEnergyTotals | null } {
    const centerDay = days.find(d => d.day === date) ?? days[0];
    const bounds = displayMode === 'BROWSER' ? browserDayBoundsMs(date) : null;
    if (displayMode === 'BROWSER' && !bounds) return { points: [], status: null, totals: null };

    const points: HistoryPowerPoint[] = [];
    let solarWh = 0;
    let loadWh = 0;
    let importWh = 0;
    let exportWh = 0;
    let chargeWh = 0;
    let dischargeWh = 0;

    // Site mode trusts server totals. Browser mode clips neighbouring records to local midnight.
    const records = bounds ? days : centerDay ? [centerDay] : [];
    for (const day of records) {
        const startMs = Date.parse(day.dayStart);
        if (!Number.isFinite(startMs)) continue;
        const loadArr = day.loadWh ?? [];
        const solarArr = day.solarWh ?? [];
        const gridArr = day.gridWh ?? [];
        const batteryArr = day.batteryWh ?? [];
        const socArr = day.batterySoc ?? [];
        const slotCount = Math.max(loadArr.length, solarArr.length, gridArr.length, batteryArr.length);

        for (let i = 0; i < slotCount; i++) {
            const slotMs = startMs + i * SLOT_MS;
            if (bounds && (slotMs < bounds.startMs || slotMs >= bounds.endMs)) continue;
            const load = loadArr[i] ?? null;
            const solar = solarArr[i] ?? null;
            const grid = gridArr[i] ?? null;
            const battery = batteryArr[i] ?? null;
            if (load === null && solar === null && grid === null && battery === null) continue;
            points.push({
                timestamp: new Date(slotMs).toISOString(),
                powerWatts: energyToAveragePower(load ?? 0, 5),
                solarWatts: energyToAveragePower(solar ?? 0, 5),
                gridWatts: energyToAveragePower(grid ?? 0, 5),
                batteryWatts: energyToAveragePower(battery ?? 0, 5),
                batterySoc: socArr[i] ?? null,
            });
            if (!bounds) continue;
            solarWh += solar ?? 0;
            loadWh += load ?? 0;
            if (grid !== null) {
                if (grid >= 0) importWh += grid;
                else exportWh += -grid;
            }
            if (battery !== null) {
                if (battery >= 0) chargeWh += battery;
                else dischargeWh += -battery;
            }
        }
    }

    if (!bounds) {
        return { points, status: centerDay?.status ?? null, totals: centerDay?.totals ?? null };
    }
    points.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    const hasGapped = days.some(d => d.status === 'gapped');
    const status: DayRecordJson['status'] | null = hasGapped ? 'gapped' : (centerDay?.status ?? null);
    const totals: DayEnergyTotals | null = points.length > 0
        ? {
            solarWh: roundTenths(solarWh),
            loadWh: roundTenths(loadWh),
            importWh: roundTenths(importWh),
            exportWh: roundTenths(exportWh),
            chargeWh: roundTenths(chargeWh),
            dischargeWh: roundTenths(dischargeWh),
        }
        : (centerDay?.totals ?? null);

    return { points, status, totals };
}
