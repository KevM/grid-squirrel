import { resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { VehiclePruneCar } from './finished-drives';

// Sync and job edits use updatedAt for legacy cars without a creation date.
// Forecast and API callers leave the missing date for the subscription fallback.
export function calendarCars(
    jobs: readonly Pick<SiteLoadProfile, 'id' | 'kind' | 'carSettings' | 'createdAt' | 'updatedAt'>[],
    missingCreationDate: 'updatedAt' | 'subscription',
): VehiclePruneCar[] {
    const cars: VehiclePruneCar[] = [];
    for (const job of jobs) {
        if (job.kind !== 'car' || !job.carSettings) continue;
        cars.push({
            jobId: job.id,
            capacityKwh: job.carSettings.capacityKwh,
            initialStateOfCharge: job.carSettings.initialStateOfCharge,
            driving: resolveCarDrivingSettings(job.carSettings),
            createdAt: job.createdAt ?? (missingCreationDate === 'updatedAt' ? job.updatedAt : null) ?? null,
        });
    }
    return cars;
}
