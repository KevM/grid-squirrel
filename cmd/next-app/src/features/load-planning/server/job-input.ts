import { estimateCarChargeWasm } from './wasm';
import type { SmartShiftCarSettingsDTO } from '@/features/load-planning/contracts';
import {
    applyCarChargeQuickEdit,
    DEFAULT_CAR_DURATION_HOURS,
    DEFAULT_CAR_ENERGY_KWH,
    validateJobFields,
    type CreateJobInput,
    type SiteLoadProfile,
    type UpdateJobInput,
} from '@/features/load-planning/domain/jobs';
import { mergeCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';

export class SmartShiftJobsValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'SmartShiftJobsValidationError';
    }
}

export async function deriveCarEnergyAndDuration(
    carSettings: SmartShiftCarSettingsDTO,
    fallback?: { energyKwh: number; durationHours: number },
): Promise<{ energyKwh: number; durationHours: number }> {
    const estimate = await estimateCarChargeWasm({
        capacityKwh: carSettings.capacityKwh,
        initialStateOfCharge: carSettings.initialStateOfCharge,
        targetStateOfCharge: carSettings.targetStateOfCharge,
        chargingLevel: carSettings.chargingLevel,
        snapStatesOfCharge: false,
    });
    if (estimate.wallKwh > 0 && estimate.durationHours > 0) {
        return {
            energyKwh: estimate.wallKwh,
            durationHours: estimate.durationHours,
        };
    }
    return {
        energyKwh: fallback && fallback.energyKwh > 0 ? fallback.energyKwh : DEFAULT_CAR_ENERGY_KWH,
        durationHours: fallback && fallback.durationHours > 0 ? fallback.durationHours : DEFAULT_CAR_DURATION_HOURS,
    };
}

function checked(fields: Parameters<typeof validateJobFields>[0]) {
    const result = validateJobFields(fields);
    if (!result.ok) throw new SmartShiftJobsValidationError(result.error);
    return result.value;
}

export async function prepareNewJob(input: CreateJobInput) {
    const fields = {
        name: input.name,
        kind: input.kind,
        carSettings: input.carSettings ?? null,
        size: input.size ?? null,
        actionVerb: input.actionVerb ?? null,
        symbol: input.symbol ?? null,
    };
    if (input.kind === 'car' && input.carSettings) {
        const initial = checked({ ...fields, energyKwh: DEFAULT_CAR_ENERGY_KWH, durationHours: DEFAULT_CAR_DURATION_HOURS });
        return checked({ ...fields, ...await deriveCarEnergyAndDuration(initial.carSettings!) });
    }
    return checked({ ...fields, energyKwh: input.energyKwh, durationHours: input.durationHours });
}

export async function prepareJobUpdate(current: SiteLoadProfile, patch: UpdateJobInput) {
    // Driving keys the client left out keep their saved values (see mergeCarDrivingSettings).
    let nextCarSettings =
        patch.carSettings !== undefined
            ? patch.carSettings && mergeCarDrivingSettings(current.carSettings ?? null, patch.carSettings)
            : current.carSettings ?? null;
    if (current.kind === 'car' && patch.quickEditCarCharge && nextCarSettings) {
        nextCarSettings = applyCarChargeQuickEdit(nextCarSettings, patch.quickEditCarCharge);
    }

    const fields = {
        name: patch.name ?? current.name,
        kind: current.kind,
        carSettings: nextCarSettings,
        size: patch.size !== undefined ? patch.size : current.size ?? null,
        actionVerb: patch.actionVerb !== undefined ? patch.actionVerb : current.actionVerb ?? null,
        symbol: patch.symbol !== undefined ? patch.symbol : current.symbol ?? null,
    };
    if (current.kind === 'car' && (patch.carSettings !== undefined || patch.quickEditCarCharge !== undefined)) {
        const prior = { energyKwh: current.energyKwh, durationHours: current.durationHours };
        const initial = checked({ ...fields, ...prior, size: null });
        return checked({ ...fields, ...await deriveCarEnergyAndDuration(initial.carSettings!, prior) });
    }
    return checked({
        ...fields,
        energyKwh: patch.energyKwh ?? current.energyKwh,
        durationHours: patch.durationHours ?? current.durationHours,
    });
}
