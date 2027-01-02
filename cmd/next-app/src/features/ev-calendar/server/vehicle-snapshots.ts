import {
    VEHICLE_SOC_CONFIDENCES, VEHICLE_SOC_SOURCES, type VehicleSocSource, type VehicleSocConfidence,
    type VehicleSocSnapshot,
} from '../contracts/vehicle';
import type { Pool, PoolClient } from 'pg';

// State-of-charge snapshots per EV job. v1 writes manual and estimated anchors; v2 telemetry
// (WiCAN Pro, Home Assistant, Shortcuts, Tesla vehicle API) writes measured ones through the same
// table, so the planner reads one interface whatever the source.

export interface RecordVehicleSocInput {
    socPct: number;
    unclampedSocPct?: number | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recordedAt: Date;
}

export class VehicleSocValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'VehicleSocValidationError';
    }
}

export interface RawSnapshotRow {
    id: string | number;
    vehicle_job_id: string;
    soc_pct: number | string;
    unclamped_soc_pct?: number | string | null;
    source: VehicleSocSource;
    confidence: VehicleSocConfidence;
    recorded_at: Date;
}

export const mapRow = (row: RawSnapshotRow): VehicleSocSnapshot => ({
    id: Number(row.id),
    vehicleJobId: row.vehicle_job_id,
    socPct: Number(row.soc_pct),
    unclampedSocPct: row.unclamped_soc_pct === null || row.unclamped_soc_pct === undefined
        ? null
        : Number(row.unclamped_soc_pct),
    source: row.source,
    confidence: row.confidence,
    recordedAt: row.recorded_at.toISOString(),
});

type Queryable = Pick<Pool, 'query'> | PoolClient;

export async function insertVehicleSocSnapshot(
    db: Queryable,
    siteId: string,
    vehicleJobId: string,
    input: RecordVehicleSocInput,
): Promise<VehicleSocSnapshot | null> {
    if (!Number.isFinite(input.socPct) || input.socPct < 0 || input.socPct > 100) {
        throw new VehicleSocValidationError('Charge must be between 0% and 100%.');
    }
    if (!VEHICLE_SOC_SOURCES.includes(input.source)) throw new VehicleSocValidationError('Unknown charge source.');
    if (!VEHICLE_SOC_CONFIDENCES.includes(input.confidence)) throw new VehicleSocValidationError('Unknown charge confidence.');
    if (!Number.isFinite(input.recordedAt.getTime())) throw new VehicleSocValidationError('Invalid time.');
    const unclamped = input.unclampedSocPct !== undefined && input.unclampedSocPct !== null && Number.isFinite(input.unclampedSocPct)
        ? input.unclampedSocPct
        : null;
    const res = await db.query<RawSnapshotRow>(
        `INSERT INTO "VehicleSocSnapshot" (site_id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at)
         SELECT $1, $2, $3, $4, $5, $6, $7
         WHERE EXISTS (SELECT 1 FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2 AND kind = 'car')
         RETURNING id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at`,
        [siteId, vehicleJobId, input.socPct, unclamped, input.source, input.confidence, input.recordedAt],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
}

// A detected charge can prevent a repeat detection, but it cannot tell us
// whether a driver already used the outbound leg of an unfinished trip.
const snapshotFilters = {
    latest: '',
    confirmed: "AND source <> 'estimated_drift'",
    direct: "AND source NOT IN ('estimated_drift', 'detected_charge')",
} as const;

export function snapshotQuery(selection: keyof typeof snapshotFilters) {
    return `SELECT DISTINCT ON (vehicle_job_id) id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
         FROM "VehicleSocSnapshot"
         WHERE site_id = $1 ${snapshotFilters[selection]}
         ORDER BY vehicle_job_id, recorded_at DESC, id DESC`;
}

export async function readVehicleSnapshots(
    db: Queryable,
    siteId: string,
    selection: keyof typeof snapshotFilters,
): Promise<Map<string, VehicleSocSnapshot>> {
    const res = await db.query<RawSnapshotRow>(
        snapshotQuery(selection),
        [siteId],
    );
    return new Map(res.rows.map(row => [row.vehicle_job_id, mapRow(row)]));
}
