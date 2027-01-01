import type { DayRecordJson } from '@/lib/day-records';
import type { EnergyData } from '@/lib/db-types';
import { energyToAveragePower } from '@/lib/energy-utils';
import type { Schedule } from '@/lib/schedule';

const SLOT_MS = 5 * 60 * 1000;

/**
 * Convert non-null 5-minute slots in `day` at or before `now` into
 * `EnergyData` rows, preserving `EnergyData` Wh units and sign conventions
 * (`battery_power` + = charge, `grid_power` + = import).
 */
export function dayToEnergyRows(day: DayRecordJson | null | undefined, now: Date): EnergyData[] {
    if (!day) return [];
    const dayStart = Date.parse(day.dayStart);
    if (!Number.isFinite(dayStart)) return [];
    const slotCount = Math.max(
        day.solarWh?.length ?? 0,
        day.loadWh?.length ?? 0,
        day.gridWh?.length ?? 0,
        day.batteryWh?.length ?? 0,
    );
    const cutoff = +now;
    const rows: EnergyData[] = [];
    for (let slot = 0; slot < slotCount; slot++) {
        const t = dayStart + slot * SLOT_MS;
        if (t > cutoff) break;
        const solarWh = day.solarWh?.[slot];
        const loadWh = day.loadWh?.[slot];
        const gridWh = day.gridWh?.[slot];
        const batteryWh = day.batteryWh?.[slot];
        if (solarWh == null || loadWh == null || gridWh == null || batteryWh == null) continue;
        rows.push({
            timestamp: new Date(t),
            site_id: '',
            tariff_id: 0,
            tariff_schedule_id: null,
            load_power: loadWh,
            solar_power: solarWh,
            grid_power: gridWh,
            battery_power: batteryWh,
            battery_soc: day.batterySoc?.[slot] ?? null,
        });
    }
    if (day.extraSamples?.length) {
        for (const extra of day.extraSamples) {
            const t = Date.parse(extra.timestamp);
            if (!Number.isFinite(t) || t > cutoff) continue;
            rows.push({
                timestamp: new Date(t),
                site_id: '',
                tariff_id: 0,
                tariff_schedule_id: null,
                load_power: extra.loadWh,
                solar_power: extra.solarWh,
                grid_power: extra.gridWh,
                battery_power: extra.batteryWh,
                battery_soc: extra.batterySoc,
            });
        }
        rows.sort((a, b) => +a.timestamp - +b.timestamp);
    }
    return rows;
}

export interface TodayPeriodUsage {
    touName?: string;
    tariff: { id: number };
    solarProduction: number;
    homeUsage: number;
    gridUsage: number;
}

/** Today's solar, home, and grid Wh grouped by TOU period up to `now`. */
export function todayPeriodsFromRows(
    rows: readonly EnergyData[],
    schedule: Schedule | null,
): TodayPeriodUsage[] {
    if (rows.length === 0) return [];
    const byName = new Map<string, TodayPeriodUsage>();
    for (const row of rows) {
        const tp = schedule ? schedule.getTariffPeriod(row.timestamp) : null;
        const touName = tp ? (tp.schedule.name || 'Standard') : 'Unknown';
        const tariffId = tp ? tp.tariff.id : 0;
        let entry = byName.get(touName);
        if (!entry) {
            entry = { touName, tariff: { id: tariffId }, solarProduction: 0, homeUsage: 0, gridUsage: 0 };
            byName.set(touName, entry);
        }
        entry.solarProduction += row.solar_power;
        entry.homeUsage += row.load_power;
        entry.gridUsage += row.grid_power;
    }
    return Array.from(byName.values());
}

export interface LatestSlotPower {
    timestamp: Date;
    solarPower: number;
    loadPower: number;
    gridPower: number;
    batteryPower: number;
    batterySoc: number | null;
}

/** Rows are chronological. Prefer a regular slot over an extra sample at the same instant. */
export function latestSlotPower(rows: readonly EnergyData[]): LatestSlotPower | null {
    let index = rows.length - 1;
    if (index < 0) return null;
    while (index > 0 && +rows[index - 1].timestamp === +rows[index].timestamp) index--;
    const row = rows[index];
    return {
        timestamp: row.timestamp,
        solarPower: energyToAveragePower(row.solar_power),
        loadPower: energyToAveragePower(row.load_power),
        gridPower: energyToAveragePower(row.grid_power),
        // Stored Wh are positive for charge. Live watts are positive for discharge.
        batteryPower: 0 - energyToAveragePower(row.battery_power),
        batterySoc: row.battery_soc ?? null,
    };
}
