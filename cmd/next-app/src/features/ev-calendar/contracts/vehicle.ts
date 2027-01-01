export const VEHICLE_SOC_SOURCES = [
    'manual', 'detected_charge', 'estimated_drift', 'wican_webhook', 'tesla_vehicle', 'other_webhook',
] as const;
export type VehicleSocSource = (typeof VEHICLE_SOC_SOURCES)[number];

export const VEHICLE_SOC_CONFIDENCES = ['measured', 'anchored', 'estimated'] as const;
export type VehicleSocConfidence = (typeof VEHICLE_SOC_CONFIDENCES)[number];

export interface VehicleSocSnapshot {
    id: number;
    vehicleJobId: string;
    socPct: number;
    /** Pre-clamp SoC trajectory (may be < 0) so unconfirmed charging reconciles against full driving deductions. */
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: string;
}

export interface VehicleCurrentSoc {
    socPct: number;
    /** Preserved pre-clamp SoC when < 0 so settings boundaries don't discard unconfirmed-charge deficits. */
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: string;
}
