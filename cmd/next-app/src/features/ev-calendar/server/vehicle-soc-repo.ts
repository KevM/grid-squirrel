import type { VehicleCurrentSoc, VehicleSocSnapshot } from '../contracts/vehicle';
import type { Pool } from 'pg';
import { resolveVehicleCurrentSoc } from '../domain/vehicle-soc';
import { pool as defaultPool } from '@/lib/db';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import { confirmCharge, dismissCharge, dismissedThrough, recordManualCharge, type ChargeConfirmation } from './charge-anchors';
import {
    insertVehicleSocSnapshot, readVehicleSnapshots, mapRow, snapshotQuery, type RawSnapshotRow, type RecordVehicleSocInput,
} from './vehicle-snapshots';

export { insertVehicleSocSnapshot, readVehicleSnapshots, VehicleSocValidationError, type RecordVehicleSocInput } from './vehicle-snapshots';

export class VehicleSocRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    /** Records a snapshot for a car job on the site; null when the job is not a car on this site. */
    async record(siteId: string, vehicleJobId: string, input: RecordVehicleSocInput): Promise<VehicleSocSnapshot | null> {
        return insertVehicleSocSnapshot(this.db, siteId, vehicleJobId, input);
    }

    /** The most recent snapshot by recorded time, or null. */
    async latest(siteId: string, vehicleJobId: string): Promise<VehicleSocSnapshot | null> {
        const res = await this.db.query<RawSnapshotRow>(
            `SELECT id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
             FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND vehicle_job_id = $2
             ORDER BY recorded_at DESC, id DESC
             LIMIT 1`,
            [siteId, vehicleJobId],
        );
        return res.rows[0] ? mapRow(res.rows[0]) : null;
    }

    /** Latest snapshot per car job on the site in one query. */
    latestBySite(siteId: string) {
        return readVehicleSnapshots(this.db, siteId, 'latest');
    }

    /** Detected charges suppress duplicate detection, but drift does not. */
    latestConfirmedAnchorsBySite(siteId: string) {
        return readVehicleSnapshots(this.db, siteId, 'confirmed');
    }

    /** Read both snapshot selections and optional prompt dismissal from one database snapshot. */
    async forecastChargeState(siteId: string, includeChargeDetection: boolean) {
        type Row = (RawSnapshotRow & { kind: 'latest' | 'confirmed' } | { kind: null })
            & { dismissed_at: Date | null };
        const result = await this.db.query<Row>(
            `WITH snapshots AS (
                SELECT 'latest' AS kind, current_soc.* FROM (${snapshotQuery('latest')}) current_soc
                UNION ALL
                SELECT 'confirmed' AS kind, anchor.* FROM (${snapshotQuery('confirmed')}) anchor
             )
             SELECT snapshots.*, prompt.dismissed_at
             FROM (SELECT CASE WHEN $2::boolean THEN
                 (SELECT charge_ended_at FROM "SiteDetectedChargeDismissal" WHERE site_id = $1)
             END AS dismissed_at) prompt
             LEFT JOIN snapshots ON true`,
            [siteId, includeChargeDetection],
        );
        const snapshotsByJob = new Map<string, VehicleSocSnapshot>();
        const confirmedAnchorsByJob = new Map<string, VehicleSocSnapshot>();
        for (const row of result.rows) {
            // A dismissal can exist before any battery readings.
            if (row.kind === null) continue;
            const target = row.kind === 'latest' ? snapshotsByJob : confirmedAnchorsByJob;
            target.set(row.vehicle_job_id, mapRow(row));
        }
        return { snapshotsByJob, confirmedAnchorsByJob, dismissedEndedAt: result.rows[0]?.dismissed_at ?? null };
    }

    /** Unified current-SoC getter used by planner and UI (v1 estimated + v2 measured seam). */
    async getVehicleCurrentSoc(
        siteId: string,
        job: Pick<SiteLoadProfile, 'id' | 'carSettings' | 'updatedAt' | 'createdAt'>,
        now: Date = new Date(),
    ): Promise<VehicleCurrentSoc> {
        const latestSnapshot = await this.latest(siteId, job.id);
        return resolveVehicleCurrentSoc(job, latestSnapshot, now);
    }

    getDismissedChargeEndedAt(siteId: string) {
        return dismissedThrough(this.db, siteId);
    }

    dismissDetectedCharge(siteId: string, chargeEndedAt: Date) {
        return dismissCharge(this.db, siteId, chargeEndedAt);
    }

    recordManualCharge(siteId: string, jobId: string, socPct: number, recordedAt: Date) {
        return recordManualCharge(this.db, siteId, jobId, socPct, recordedAt);
    }

    confirmDetectedChargeAtomically(
        siteId: string, jobId: string, input: ChargeConfirmation,
    ): Promise<{ claimed: boolean; snapshot: VehicleSocSnapshot | null; socPct: number | null; notFound?: boolean }> {
        return confirmCharge(this.db, siteId, jobId, input);
    }

    /** Deletes snapshots recorded before `before`, keeping each car's latest; returns the count removed. */
    async prune(siteId: string, before: Date): Promise<number> {
        const res = await this.db.query(
            `DELETE FROM "VehicleSocSnapshot" s
             WHERE s.site_id = $1 AND s.recorded_at < $2
               AND s.id <> (
                 SELECT latest.id FROM "VehicleSocSnapshot" latest
                 WHERE latest.site_id = s.site_id AND latest.vehicle_job_id = s.vehicle_job_id
                 ORDER BY latest.recorded_at DESC, latest.id DESC LIMIT 1)`,
            [siteId, before],
        );
        return res.rowCount ?? 0;
    }
}
