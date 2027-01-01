import metadata from '@/lib/job-metadata.generated.json';
import { jobRules } from '@/lib/job-rules';

// Efficiency unit conversion and presets for EV driving forecast settings.
// Stored canonically on SmartShiftCarSettingsDTO as `efficiencyMiPerKwh`.

export type EfficiencyUnit = 'mi_per_kwh' | 'wh_per_mi' | 'km_per_kwh' | 'kwh_per_100km';

export const KM_PER_MILE = metadata.kmPerMile;
export const MINIMUM_EFFICIENCY_MI_PER_KWH = metadata.minimum;
export const MAXIMUM_EFFICIENCY_MI_PER_KWH = metadata.maximum;

export interface EfficiencyUnitOption {
    unit: EfficiencyUnit;
    label: string;
    shortLabel: string;
    step: number;
}

export const EFFICIENCY_UNITS: readonly EfficiencyUnitOption[] = [
    { unit: 'mi_per_kwh', label: 'mi/kWh', shortLabel: 'mi/kWh', step: 0.1 },
    { unit: 'wh_per_mi', label: 'Wh/mi', shortLabel: 'Wh/mi', step: 5 },
    { unit: 'km_per_kwh', label: 'km/kWh', shortLabel: 'km/kWh', step: 0.1 },
    { unit: 'kwh_per_100km', label: 'kWh/100km', shortLabel: 'kWh/100km', step: 0.5 },
];

export interface EfficiencyPreset {
    id: 'sedan' | 'crossover' | 'suv_truck';
    label: string;
    efficiencyMiPerKwh: number;
}

export const CROSSOVER_MI_PER_KWH = metadata.crossover;
export const EFFICIENCY_PRESETS = metadata.presets as readonly EfficiencyPreset[];

const unitCode = { mi_per_kwh: 0, wh_per_mi: 1, km_per_kwh: 2, kwh_per_100km: 3 };

export function fromMiPerKwh(miPerKwh: number, unit: EfficiencyUnit): number {
    return jobRules.display(miPerKwh, unitCode[unit]);
}

export function toMiPerKwh(value: number, unit: EfficiencyUnit): number | null {
    const miles = jobRules.canonical(value, unitCode[unit]);
    return Number.isFinite(miles) ? miles : null;
}

/** Formats a canonical mi/kWh value for display in the given unit. */
export function formatEfficiency(miPerKwh: number, unit: EfficiencyUnit): string {
    const converted = fromMiPerKwh(miPerKwh, unit);
    const decimals = unit === 'wh_per_mi' ? 0 : 1;
    const option = EFFICIENCY_UNITS.find(u => u.unit === unit)!;
    return `${converted.toFixed(decimals)} ${option.shortLabel}`;
}
