import metadata from '@/lib/job-metadata.generated.json';
import { jobRules } from '@/lib/job-rules';
import { CROSSOVER_MI_PER_KWH } from '@/features/load-planning/domain/efficiency-units';
import type {
    SmartShiftCarSettingsDTO,
    SmartShiftLoadProfileDTO,
} from '@/features/load-planning/contracts';

export type JobKind = 'car' | 'appliance' | 'custom';
export type JobSize = 'small' | 'medium' | 'large';
export type CarChargingLevel = 'level1' | 'level2';

export interface SiteLoadProfile extends SmartShiftLoadProfileDTO {
    sortOrder: number;
    isSelected: boolean;
    isLastEv: boolean;
    createdAt?: string;
    updatedAt?: string;
}

export interface CreateJobInput {
    name: string;
    kind: JobKind;
    energyKwh?: number;
    durationHours?: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: JobSize | null;
    actionVerb?: string | null;
    symbol?: string | null;
}

export interface UpdateJobInput {
    name?: string;
    energyKwh?: number;
    durationHours?: number;
    carSettings?: SmartShiftCarSettingsDTO | null;
    size?: JobSize | null;
    actionVerb?: string | null;
    symbol?: string | null;
    /** Quick-edit 5% stepped charge update for EV jobs. */
    quickEditCarCharge?: {
        current?: number;
        target?: number;
    };
}

export const MAXIMUM_JOB_NAME_LENGTH = metadata.maximumNameLength;
export const MAXIMUM_CAR_CAPACITY_KWH = metadata.maximumCapacity;
export const CAR_CHARGE_STEP = metadata.step;
export const DEFAULT_CAR_ENERGY_KWH = metadata.energy;
export const DEFAULT_CAR_DURATION_HOURS = metadata.duration;

export interface JobSizePreset {
    size: JobSize;
    title: string;
    defaultEnergyKwh: number;
    energyStepKwh: number;
    defaultDurationHours: number;
}

export const JOB_SIZE_PRESETS = metadata.sizes as readonly JobSizePreset[];

export interface JobTemplate {
    id: string;
    title: string;
    subtitle: string;
    symbol: string;
    draft: {
        name: string;
        kind: JobKind;
        energyKwh: number;
        durationHours: number;
        carSettings: SmartShiftCarSettingsDTO | null;
        size: JobSize | null;
        symbol: string | null;
    };
}

// Keep Web's existing empty custom field and car label.
export const JOB_TEMPLATES: readonly JobTemplate[] = metadata.templates.map(({ draft, ...template }) => ({
    ...template,
    draft: {
        ...draft,
        name: template.id === 'custom' ? '' : template.id === 'ev' ? 'Charge the car' : draft.name,
        kind: draft.kind as JobKind,
        carSettings: (draft.carSettings ?? null) as SmartShiftCarSettingsDTO | null,
        size: (draft.size ?? null) as JobSize | null,
    },
}));

export interface StarterProfileSeed {
    id: string;
    name: string;
    kind: JobKind;
    energyKwh: number;
    durationHours: number;
    carSettings: SmartShiftCarSettingsDTO | null;
    size: JobSize | null;
    actionVerb: string | null;
    symbol: string | null;
    sortOrder: number;
    isSelected: boolean;
    isLastEv: boolean;
}

export const STARTER_LOAD_PROFILES: readonly StarterProfileSeed[] =
    ['car', 'washer-dryer-combo', 'dishwasher'].map((id, sortOrder) => {
        const profile = metadata.profiles.find(item => item.id === id)!;
        return {
            ...profile,
            kind: profile.kind as JobKind,
            carSettings: (profile.carSettings ?? null) as SmartShiftCarSettingsDTO | null,
            size: null, actionVerb: null, symbol: null, sortOrder,
            isSelected: sortOrder === 0, isLastEv: id === 'car',
        };
    });

export const snapCarCharge = jobRules.snap;

export function stepUpCarCharge(value: number): number {
    return Math.min(100, snapCarCharge(value) + CAR_CHARGE_STEP);
}

export function stepDownCarCharge(value: number): number {
    return Math.max(0, snapCarCharge(value) - CAR_CHARGE_STEP);
}

export function applyCarChargeQuickEdit(
    settings: SmartShiftCarSettingsDTO,
    patch: { current?: number; target?: number },
): SmartShiftCarSettingsDTO {
    let initialStateOfCharge = settings.initialStateOfCharge;
    let targetStateOfCharge = settings.targetStateOfCharge;
    if (patch.current !== undefined) {
        initialStateOfCharge = snapCarCharge(patch.current);
        targetStateOfCharge = jobRules.target(initialStateOfCharge, targetStateOfCharge);
    }
    if (patch.target !== undefined) {
        targetStateOfCharge = jobRules.target(initialStateOfCharge, snapCarCharge(patch.target));
    }
    return {
        ...settings,
        initialStateOfCharge,
        targetStateOfCharge,
    };
}

export function normalizeOptionalText(value: string | null | undefined): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function isValidJobKind(value: unknown): value is JobKind {
    return value === 'car' || value === 'appliance' || value === 'custom';
}

export function isValidJobSize(value: unknown): value is JobSize {
    return value === 'small' || value === 'medium' || value === 'large';
}

export function isValidCarChargingLevel(value: unknown): value is CarChargingLevel {
    return value === 'level1' || value === 'level2';
}

// --- Driving-forecast settings on EV jobs (calendar trips) ---

export const DEFAULT_CHARGING_EFFICIENCY = metadata.efficiency;
export const DEFAULT_COMFORT_FLOOR_PCT = metadata.floor;
export const DEFAULT_DAILY_BASELINE_MILES = metadata.baseline;
export const MAXIMUM_CALENDAR_TAGS = jobRules.tagLimit();
export const MAXIMUM_CALENDAR_TAG_LENGTH = jobRules.tagLength();

type CarDrivingFields = Pick<
    SmartShiftCarSettingsDTO,
    | 'efficiencyMiPerKwh'
    | 'chargingEfficiency'
    | 'calendarTags'
    | 'isDefaultCalendarCar'
    | 'comfortFloorPct'
    | 'dailyBaselineMiles'
>;

const CAR_DRIVING_KEYS: readonly (keyof CarDrivingFields)[] = [
    'efficiencyMiPerKwh',
    'chargingEfficiency',
    'calendarTags',
    'isDefaultCalendarCar',
    'comfortFloorPct',
    'dailyBaselineMiles',
];

export interface ResolvedCarDrivingSettings {
    efficiencyMiPerKwh: number | null;
    chargingEfficiency: number;
    calendarTags: string[];
    isDefaultCalendarCar: boolean;
    comfortFloorPct: number;
    dailyBaselineMiles: number;
}

/** Lowercases and strips a leading `#`; returns null when the result is not a usable tag. */
export function normalizeCalendarTag(value: string): string | null {
    const tag = value.trim().replace(/^#/, '').toLowerCase();
    if (!tag.length || tag.length > MAXIMUM_CALENDAR_TAG_LENGTH) return null;
    for (let i = 0; i < tag.length; i++) {
        if (!jobRules.tagCharacter(tag.charCodeAt(i))) return null;
    }
    return tag;
}

export function parseCalendarTags(entries: readonly unknown[]): { tags: string[] } | { error: string } {
    const tags = new Set<string>();
    for (const entry of entries) {
        const tag = typeof entry === 'string' ? normalizeCalendarTag(entry) : null;
        if (!tag) return { error: 'Calendar tags may use only letters, numbers, - and _.' };
        tags.add(tag);
        if (tags.size > MAXIMUM_CALENDAR_TAGS) return { error: `Use at most ${MAXIMUM_CALENDAR_TAGS} calendar tags.` };
    }
    return { tags: [...tags] };
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Validates the optional driving fields. Absent keys stay absent so EV jobs saved before the
 * calendar feature serialize exactly as before.
 */
function validateCarDrivingFields(
    raw: Record<string, unknown>,
): { ok: true; value: CarDrivingFields } | { ok: false; error: string } {
    const value: CarDrivingFields = {};
    if (raw.efficiencyMiPerKwh !== undefined) {
        const efficiency = raw.efficiencyMiPerKwh;
        if (efficiency !== null && (!isFiniteNumber(efficiency) || efficiency < metadata.minimum || efficiency > metadata.maximum)) {
            return { ok: false, error: 'Efficiency must be between 0.5 and 10 mi/kWh.' };
        }
        value.efficiencyMiPerKwh = efficiency;
    }
    if (raw.chargingEfficiency !== undefined) {
        const efficiency = raw.chargingEfficiency;
        if (!isFiniteNumber(efficiency) || efficiency < 0.5 || efficiency > 1) {
            return { ok: false, error: 'Charging efficiency must be between 50% and 100%.' };
        }
        value.chargingEfficiency = efficiency;
    }
    if (raw.calendarTags !== undefined) {
        if (!Array.isArray(raw.calendarTags) || raw.calendarTags.length > MAXIMUM_CALENDAR_TAGS) {
            return { ok: false, error: `Calendar tags must be a list of at most ${MAXIMUM_CALENDAR_TAGS} tags.` };
        }
        const parsed = parseCalendarTags(raw.calendarTags);
        if ('error' in parsed) return { ok: false, error: parsed.error };
        value.calendarTags = parsed.tags;
    }
    if (raw.isDefaultCalendarCar !== undefined) {
        if (typeof raw.isDefaultCalendarCar !== 'boolean') {
            return { ok: false, error: 'The default car setting must be on or off.' };
        }
        value.isDefaultCalendarCar = raw.isDefaultCalendarCar;
    }
    if (raw.comfortFloorPct !== undefined) {
        const floor = raw.comfortFloorPct;
        if (!isFiniteNumber(floor) || floor < 0 || floor > 90 || floor % CAR_CHARGE_STEP !== 0) {
            return { ok: false, error: 'Comfort floor must be 0% to 90% in 5% steps.' };
        }
        value.comfortFloorPct = floor;
    }
    if (raw.dailyBaselineMiles !== undefined) {
        const miles = raw.dailyBaselineMiles;
        if (!isFiniteNumber(miles) || miles < 0 || miles > 500) {
            return { ok: false, error: 'Daily miles must be between 0 and 500.' };
        }
        value.dailyBaselineMiles = miles;
    }
    return { ok: true, value };
}

/** Driving settings with defaults filled in, for the calendar forecast. */
export function resolveCarDrivingSettings(settings: SmartShiftCarSettingsDTO): ResolvedCarDrivingSettings {
    return {
        efficiencyMiPerKwh: settings.efficiencyMiPerKwh ?? null,
        chargingEfficiency: settings.chargingEfficiency ?? DEFAULT_CHARGING_EFFICIENCY,
        calendarTags: settings.calendarTags ?? [],
        isDefaultCalendarCar: settings.isDefaultCalendarCar ?? false,
        comfortFloorPct: settings.comfortFloorPct ?? DEFAULT_COMFORT_FLOOR_PCT,
        dailyBaselineMiles: settings.dailyBaselineMiles ?? DEFAULT_DAILY_BASELINE_MILES,
    };
}

/**
 * Applies an incoming `carSettings` over the saved one. Driving keys the client did not send
 * keep their saved values, so a client that only knows the charge fields (older iOS builds
 * decode and re-send just those four) cannot wipe them. An explicit value, including null,
 * replaces the saved one.
 */
export function mergeCarDrivingSettings(
    saved: SmartShiftCarSettingsDTO | null,
    incoming: SmartShiftCarSettingsDTO,
): SmartShiftCarSettingsDTO {
    if (!saved) return incoming;
    const kept: CarDrivingFields = {};
    for (const key of CAR_DRIVING_KEYS) {
        if (incoming[key] === undefined && saved[key] !== undefined) Object.assign(kept, { [key]: saved[key] });
    }
    return { ...incoming, ...kept };
}

/** True when driving-forecast fields changed in a way that affects calendar attribution or routing. */
export function carDrivingSettingsChanged(
    before: SmartShiftCarSettingsDTO | null | undefined,
    after: SmartShiftCarSettingsDTO | null | undefined,
): boolean {
    if (!before || !after) return Boolean(before) !== Boolean(after);
    const prev = resolveCarDrivingSettings(before);
    const next = resolveCarDrivingSettings(after);
    return (
        prev.efficiencyMiPerKwh !== next.efficiencyMiPerKwh
        || prev.chargingEfficiency !== next.chargingEfficiency
        || prev.isDefaultCalendarCar !== next.isDefaultCalendarCar
        || prev.comfortFloorPct !== next.comfortFloorPct
        || prev.dailyBaselineMiles !== next.dailyBaselineMiles
        || prev.calendarTags.length !== next.calendarTags.length
        || prev.calendarTags.some((tag, index) => tag !== next.calendarTags[index])
    );
}

/** Grid/wall kWh to replace a drive: `(miles / mi-per-kWh) / charging efficiency`. */
export function drivingWallKwh(
    distanceMiles: number,
    settings: Pick<ResolvedCarDrivingSettings, 'efficiencyMiPerKwh' | 'chargingEfficiency'>,
): number {
    return distanceMiles / (settings.efficiencyMiPerKwh ?? CROSSOVER_MI_PER_KWH) / settings.chargingEfficiency;
}

export interface ValidatedJobFields {
    name: string;
    kind: JobKind;
    energyKwh: number;
    durationHours: number;
    carSettings: SmartShiftCarSettingsDTO | null;
    size: JobSize | null;
    actionVerb: string | null;
    symbol: string | null;
}

export function validateJobFields(candidate: {
    name: unknown;
    kind: unknown;
    energyKwh: unknown;
    durationHours: unknown;
    carSettings: unknown;
    size: unknown;
    actionVerb?: unknown;
    symbol?: unknown;
}): { ok: true; value: ValidatedJobFields } | { ok: false; error: string } {
    if (typeof candidate.name !== 'string') {
        return { ok: false, error: 'Enter a job name.' };
    }
    const name = candidate.name.trim();
    if (name.length === 0 || name.length > MAXIMUM_JOB_NAME_LENGTH) {
        return { ok: false, error: `Job name must be 1 to ${MAXIMUM_JOB_NAME_LENGTH} characters.` };
    }

    if (!isValidJobKind(candidate.kind)) {
        return { ok: false, error: 'Invalid job kind.' };
    }
    const kind = candidate.kind;

    if (typeof candidate.energyKwh !== 'number' || !Number.isFinite(candidate.energyKwh) || candidate.energyKwh <= 0) {
        return { ok: false, error: 'Energy must be greater than zero.' };
    }
    if (
        typeof candidate.durationHours !== 'number' ||
        !Number.isFinite(candidate.durationHours) ||
        candidate.durationHours <= 0
    ) {
        return { ok: false, error: 'Duration must be greater than zero.' };
    }

    let size: JobSize | null = null;
    if (candidate.size !== undefined && candidate.size !== null) {
        if (!isValidJobSize(candidate.size)) {
            return { ok: false, error: 'Invalid job size.' };
        }
        if (kind !== 'custom') {
            return { ok: false, error: 'Job size is only allowed on custom jobs.' };
        }
        size = candidate.size;
    }

    let carSettings: SmartShiftCarSettingsDTO | null = null;
    if (kind === 'car') {
        if (!candidate.carSettings || typeof candidate.carSettings !== 'object') {
            return { ok: false, error: 'Car charge settings are required for electric car jobs.' };
        }
        const raw = candidate.carSettings as Record<string, unknown>;
        const capacityKwh = raw.capacityKwh;
        const initialStateOfCharge = raw.initialStateOfCharge;
        const targetStateOfCharge = raw.targetStateOfCharge;
        const chargingLevel = raw.chargingLevel;

        if (
            typeof capacityKwh !== 'number' ||
            !Number.isFinite(capacityKwh) ||
            capacityKwh <= 0 ||
            capacityKwh > MAXIMUM_CAR_CAPACITY_KWH
        ) {
            return { ok: false, error: `Battery capacity must be between 1 and ${MAXIMUM_CAR_CAPACITY_KWH} kWh.` };
        }
        if (
            typeof initialStateOfCharge !== 'number' ||
            !Number.isFinite(initialStateOfCharge) ||
            initialStateOfCharge < 0 ||
            initialStateOfCharge > 100
        ) {
            return { ok: false, error: 'Current charge must be between 0% and 100%.' };
        }
        if (
            typeof targetStateOfCharge !== 'number' ||
            !Number.isFinite(targetStateOfCharge) ||
            targetStateOfCharge < initialStateOfCharge ||
            targetStateOfCharge > 100
        ) {
            return { ok: false, error: 'Target charge must be at least current charge and at most 100%.' };
        }
        if (!isValidCarChargingLevel(chargingLevel)) {
            return { ok: false, error: 'Charging level must be Level 1 or Level 2.' };
        }
        const driving = validateCarDrivingFields(raw);
        if (!driving.ok) return driving;
        carSettings = {
            capacityKwh,
            initialStateOfCharge,
            targetStateOfCharge,
            chargingLevel,
            ...driving.value,
        };
    } else if (candidate.carSettings !== undefined && candidate.carSettings !== null) {
        return { ok: false, error: 'Car charge settings are only allowed on electric car jobs.' };
    }

    const actionVerb = normalizeOptionalText(candidate.actionVerb as string | null | undefined);
    const symbol = normalizeOptionalText(candidate.symbol as string | null | undefined);

    return {
        ok: true,
        value: {
            name,
            kind,
            energyKwh: candidate.energyKwh,
            durationHours: candidate.durationHours,
            carSettings,
            size,
            actionVerb,
            symbol,
        },
    };
}
