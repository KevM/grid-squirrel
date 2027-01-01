import metadata from '@/lib/job-metadata.generated.json';
import { jobRules } from '@/lib/job-rules';
import { validateCarDrivingFields } from './driving-settings';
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
