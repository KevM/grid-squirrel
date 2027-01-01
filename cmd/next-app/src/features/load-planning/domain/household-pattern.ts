import type { EnergyData } from '@/lib/db-types';
import type { SmartShiftPlanningContextDTO } from '../contracts';
import { buildLoadPlanningContext, type LoadPlanningContext, type LoadPlanningSlot } from '@/features/load-planning/domain/load-planning-context';
import { buildGridHistory, GRID_HISTORY_DAYS, type GridHistory, type GridHistorySlot } from '@/features/load-planning/domain/load-planning-grid-history';

export type HouseholdPatternSlot = LoadPlanningSlot & Omit<GridHistorySlot, 'localMinute'>;

export interface HouseholdPattern extends Omit<LoadPlanningContext, 'slots'> {
    gridHistory: Omit<GridHistory, 'slots'>;
    slots: HouseholdPatternSlot[];
}

export interface CachedHouseholdPattern {
    pattern: HouseholdPattern;
    computedAt: string;
}

/**
 * The 14-day home/battery pattern and the 28-day grid history share one
 * read: `buildLoadPlanningContext` ignores rows before its own window.
 */
export function buildHouseholdPattern(
    rows: EnergyData[],
    timeZone: string,
    asOf: Date,
): HouseholdPattern {
    const context = buildLoadPlanningContext(rows, timeZone, asOf);
    const { slots: gridSlots, ...gridHistory } = buildGridHistory(rows, timeZone, asOf, GRID_HISTORY_DAYS);
    const gridByMinute = new Map(gridSlots.map((slot) => [slot.localMinute, slot]));
    return {
        ...context,
        gridHistory,
        slots: context.slots.map((slot) => {
            const grid = gridByMinute.get(slot.localMinute);
            return {
                ...slot,
                gridNetExportKw: grid?.gridNetExportKw ?? null,
                cautiousGridNetExportKw: grid?.cautiousGridNetExportKw ?? null,
                solarKw: grid?.solarKw ?? null,
            };
        }),
    };
}

/**
 * Map a `HouseholdPattern` into the Wasm `SmartShiftPlanningContextDTO`,
 * returning `null` whenever `pattern.availability !== 'available'`.
 */
export function toPlanningContextDTO(
    { pattern, computedAt }: CachedHouseholdPattern,
    timeZone: string,
    fallbackTime?: Date,
): SmartShiftPlanningContextDTO | null {
    if (pattern.availability !== 'available') {
        return null;
    }
    const timestamp = Date.parse(computedAt);
    const asOfMs = !Number.isFinite(timestamp) && fallbackTime ? fallbackTime.getTime() : timestamp;
    return {
        timeZone,
        asOf: Math.floor(asOfMs / 1000),
        slots: pattern.slots.map((slot) => ({
            localMinute: slot.localMinute,
            homeKw: slot.homeKw,
            batteryNetChargeKw: slot.batteryNetChargeKw,
            gridNetExportKw: slot.gridNetExportKw,
            cautiousGridNetExportKw: slot.cautiousGridNetExportKw,
        })),
    };
}
