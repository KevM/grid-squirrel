import metadata from '@/lib/job-metadata.generated.json';
import { jobRules } from '@/lib/job-rules';
import { CROSSOVER_MI_PER_KWH } from '@/features/load-planning/domain/efficiency-units';
import type { SmartShiftCarSettingsDTO } from '../contracts';

export const DEFAULT_CHARGING_EFFICIENCY = metadata.efficiency;
export const DEFAULT_COMFORT_FLOOR_PCT = metadata.floor;
export const DEFAULT_DAILY_BASELINE_MILES = metadata.baseline;
export const MAXIMUM_CALENDAR_TAGS = jobRules.tagLimit();
export const MAXIMUM_CALENDAR_TAG_LENGTH = jobRules.tagLength();

const CAR_DRIVING_KEYS = [
    'efficiencyMiPerKwh',
    'chargingEfficiency',
    'calendarTags',
    'isDefaultCalendarCar',
    'comfortFloorPct',
    'dailyBaselineMiles',
] as const satisfies readonly (keyof SmartShiftCarSettingsDTO)[];

type CarDrivingFields = Pick<SmartShiftCarSettingsDTO, typeof CAR_DRIVING_KEYS[number]>;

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
export function validateCarDrivingFields(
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
        if (!isFiniteNumber(floor) || floor < 0 || floor > 90 || floor % metadata.step !== 0) {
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
    return CAR_DRIVING_KEYS.some(key => {
        if (key !== 'calendarTags') return prev[key] !== next[key];
        return prev.calendarTags.length !== next.calendarTags.length
            || prev.calendarTags.some((tag, index) => tag !== next.calendarTags[index]);
    });
}

/** Grid/wall kWh to replace a drive: `(miles / mi-per-kWh) / charging efficiency`. */
export function drivingWallKwh(
    distanceMiles: number,
    settings: Pick<ResolvedCarDrivingSettings, 'efficiencyMiPerKwh' | 'chargingEfficiency'>,
): number {
    return distanceMiles / (settings.efficiencyMiPerKwh ?? CROSSOVER_MI_PER_KWH) / settings.chargingEfficiency;
}
