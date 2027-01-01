import {
    DEFAULT_CHARGING_EFFICIENCY,
    DEFAULT_COMFORT_FLOOR_PCT,
    DEFAULT_DAILY_BASELINE_MILES,
    parseCalendarTags,
    resolveCarDrivingSettings,
} from '@/features/load-planning/domain/driving-settings';
import type {
    CarChargingLevel,
    CreateJobInput,
    JobKind,
    JobSize,
    SiteLoadProfile,
} from '@/features/load-planning/domain/jobs';
import type { JobTemplate } from '@/features/load-planning/domain/job-catalog';
import { fromMiPerKwh, type EfficiencyUnit } from '@/features/load-planning/domain/efficiency-units';

export interface JobDraft {
    kind: JobKind;
    name: string;
    energyKwh: string;
    durationHours: string;
    size: JobSize | null;
    capacityKwh: string;
    initialSoc: string;
    targetSoc: string;
    chargingLevel: CarChargingLevel;
    efficiencyUnit: EfficiencyUnit;
    canonicalEfficiency: number | null;
    efficiencyInput: string;
    chargingEfficiencyPct: string;
    calendarTagsInput: string;
    isDefaultCalendarCar: boolean;
    comfortFloorPct: string;
    dailyBaselineMiles: string;
}

export function jobDraft(source: SiteLoadProfile | JobTemplate['draft'], jobs: SiteLoadProfile[]): JobDraft {
    const car = source.carSettings;
    const saved = 'id' in source;
    const driving = saved && car ? resolveCarDrivingSettings(car) : null;
    const efficiency = driving?.efficiencyMiPerKwh ?? null;
    const otherCar = jobs.some(job => job.kind === 'car' && (!saved || job.id !== source.id));
    return {
        kind: source.kind,
        name: source.name,
        energyKwh: String(source.energyKwh),
        durationHours: String(source.durationHours),
        size: source.size ?? null,
        capacityKwh: String(car?.capacityKwh ?? 60),
        initialSoc: String(car?.initialStateOfCharge ?? 20),
        targetSoc: String(car?.targetStateOfCharge ?? 80),
        chargingLevel: car?.chargingLevel ?? 'level2',
        efficiencyUnit: 'mi_per_kwh',
        canonicalEfficiency: efficiency,
        efficiencyInput: efficiency === null ? '' : String(efficiency),
        chargingEfficiencyPct: String(driving
            ? Number((driving.chargingEfficiency * 100).toFixed(8))
            : Math.round(DEFAULT_CHARGING_EFFICIENCY * 100)),
        calendarTagsInput: driving?.calendarTags.map(t => `#${t}`).join(', ') ?? '',
        isDefaultCalendarCar: saved ? car?.isDefaultCalendarCar ?? !otherCar : !otherCar,
        comfortFloorPct: String(driving?.comfortFloorPct ?? DEFAULT_COMFORT_FLOOR_PCT),
        dailyBaselineMiles: String(driving?.dailyBaselineMiles ?? DEFAULT_DAILY_BASELINE_MILES),
    };
}

// Never convert the rounded display value back to miles per kWh when switching units.
export function displayEfficiency(value: number | null, unit: EfficiencyUnit, input: string) {
    return {
        efficiencyUnit: unit,
        canonicalEfficiency: value,
        efficiencyInput: value === null ? input : fromMiPerKwh(value, unit).toFixed(unit === 'wh_per_mi' ? 0 : 1),
    };
}

export function jobFields(draft: JobDraft): Omit<CreateJobInput, 'kind'> {
    const name = draft.name.trim();
    if (draft.kind !== 'car') {
        return {
            name,
            energyKwh: Number(draft.energyKwh),
            durationHours: Number(draft.durationHours),
            size: draft.kind === 'custom' ? draft.size : null,
        };
    }
    if (draft.efficiencyInput.trim() !== '' && draft.canonicalEfficiency === null) {
        throw new Error('Enter a valid driving efficiency.');
    }
    const parsed = parseCalendarTags(draft.calendarTagsInput.split(/[\s,]+/).filter(Boolean));
    if ('error' in parsed) throw new Error(parsed.error);
    return {
        name,
        carSettings: {
            capacityKwh: Number(draft.capacityKwh),
            initialStateOfCharge: Number(draft.initialSoc),
            targetStateOfCharge: Number(draft.targetSoc),
            chargingLevel: draft.chargingLevel,
            efficiencyMiPerKwh: draft.canonicalEfficiency,
            chargingEfficiency: Number(draft.chargingEfficiencyPct) / 100,
            calendarTags: parsed.tags,
            isDefaultCalendarCar: draft.isDefaultCalendarCar,
            comfortFloorPct: Number(draft.comfortFloorPct),
            dailyBaselineMiles: Number(draft.dailyBaselineMiles),
        },
    };
}
