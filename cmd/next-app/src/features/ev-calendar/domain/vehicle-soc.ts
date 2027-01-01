import { resolveCarDrivingSettings, type ResolvedCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { VehicleCurrentSoc, VehicleSocSnapshot } from '../contracts/vehicle';
import { CROSSOVER_MI_PER_KWH } from '@/features/load-planning/domain/efficiency-units';

const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

// Baseline miles accrue with elapsed time, independent of local midnight.
// Leave rounding and thresholds to the display, detection and storage callers.
export function baselineBatteryKwh(
    driving: Pick<ResolvedCarDrivingSettings, 'dailyBaselineMiles' | 'efficiencyMiPerKwh'>,
    fromMs: number,
    toMs: number,
): number {
    if (!Number.isFinite(fromMs) || !(toMs > fromMs) || !(driving.dailyBaselineMiles > 0)) return 0;
    const days = (toMs - fromMs) / 86_400_000;
    return (driving.dailyBaselineMiles * days) / (driving.efficiencyMiPerKwh ?? CROSSOVER_MI_PER_KWH);
}

/**
 * Pure current-SoC resolver: starts from the latest snapshot (or the car job's manual setting)
 * and applies any unrecorded prorated `dailyBaselineMiles` drift since `recordedAt`.
 */
export function resolveVehicleCurrentSoc(
    job: Pick<SiteLoadProfile, 'carSettings' | 'updatedAt' | 'createdAt'>,
    latestSnapshot: VehicleSocSnapshot | null,
    now: Date = new Date(),
): VehicleCurrentSoc {
    const settings = job.carSettings;
    const capacityKwh = settings?.capacityKwh ?? 60;
    const fallbackSoc = settings?.initialStateOfCharge ?? 20;
    // Prefer `createdAt` when no `VehicleSocSnapshot` exists yet: edits to `initialStateOfCharge`
    // write a `manual` snapshot, whereas unrelated job edits (name, target charge, tags) advance
    // `updatedAt` and must not look like a newer current-charge measurement.
    const fallbackRecordedAt = job.createdAt ?? job.updatedAt ?? now.toISOString();

    if (!latestSnapshot) {
        return {
            socPct: fallbackSoc,
            source: 'manual',
            confidence: 'anchored',
            recordedAt: fallbackRecordedAt,
        };
    }

    if (!settings) {
        return {
            socPct: latestSnapshot.socPct,
            source: latestSnapshot.source,
            confidence: latestSnapshot.confidence,
            recordedAt: latestSnapshot.recordedAt,
        };
    }

    const driving = resolveCarDrivingSettings(settings);
    const usedKwh = baselineBatteryKwh(driving, Date.parse(latestSnapshot.recordedAt), now.getTime());
    const rawBase = latestSnapshot.unclampedSocPct ?? latestSnapshot.socPct;
    if (usedKwh > 0 && capacityKwh > 0) {
        const dropPct = (usedKwh / capacityKwh) * 100;
        if (dropPct >= 0.1) {
            const nextUnclamped = round(rawBase - dropPct, 2);
            return {
                socPct: Math.max(0, Math.min(100, round(nextUnclamped, 1))),
                ...(nextUnclamped < 0 ? { unclampedSocPct: nextUnclamped } : {}),
                source: latestSnapshot.confidence === 'measured' ? latestSnapshot.source : 'estimated_drift',
                confidence: latestSnapshot.confidence === 'measured' ? 'measured' : 'estimated',
                recordedAt: latestSnapshot.recordedAt,
            };
        }
    }

    return {
        socPct: latestSnapshot.socPct,
        ...(rawBase < 0 ? { unclampedSocPct: rawBase } : {}),
        source: latestSnapshot.source,
        confidence: latestSnapshot.confidence,
        recordedAt: latestSnapshot.recordedAt,
    };
}
