import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '@/lib/pg-transaction';
import { insertVehicleSocSnapshot, VehicleSocValidationError, type RecordVehicleSocInput } from './vehicle-snapshots';

export interface ChargeConfirmation {
    requestedChargeEndedAt: Date | null;
    recordedAt: Date;
    resolveProposal: () => Promise<{ socPct: number; unclampedSocPct?: number | null; chargeEndedAt: Date } | null>;
}

// Manual readings correct drift from the observation time. A detected charge
// corrects it from the end of the run, even if confirmed much later.
async function recordAnchor(
    client: PoolClient, siteId: string, vehicleJobId: string, input: RecordVehicleSocInput, from: Date,
) {
    const snapshot = await insertVehicleSocSnapshot(client, siteId, vehicleJobId, input);
    if (snapshot) {
        await client.query(
            `DELETE FROM "VehicleSocSnapshot"
             WHERE site_id = $1 AND vehicle_job_id = $2
               AND source = 'estimated_drift' AND recorded_at >= $3`,
            [siteId, vehicleJobId, from],
        );
    }
    return snapshot;
}

export function recordManualCharge(db: Pool, siteId: string, jobId: string, socPct: number, recordedAt: Date) {
    return withTransaction(db, client => recordAnchor(client, siteId, jobId, {
        socPct, recordedAt, source: 'manual', confidence: 'anchored',
    }, recordedAt));
}

function withChargeLock<T>(db: Pool, siteId: string, work: (client: PoolClient) => Promise<T>) {
    return withTransaction(db, async client => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('ev_detected_charge:' || $1))`, [siteId]);
        return work(client);
    });
}

export async function dismissedThrough(db: Pool | PoolClient, siteId: string) {
    const res = await db.query<{ charge_ended_at: Date }>(
        'SELECT charge_ended_at FROM "SiteDetectedChargeDismissal" WHERE site_id = $1',
        [siteId],
    );
    return res.rows[0]?.charge_ended_at ?? null;
}

async function consume(client: PoolClient, siteId: string, chargeEndedAt: Date) {
    await client.query(
        `INSERT INTO "SiteDetectedChargeDismissal" (site_id, charge_ended_at, dismissed_at)
         VALUES ($1, $2, now())
         ON CONFLICT (site_id) DO UPDATE
         SET charge_ended_at = GREATEST("SiteDetectedChargeDismissal".charge_ended_at, EXCLUDED.charge_ended_at),
             dismissed_at = now()`,
        [siteId, chargeEndedAt],
    );
}

export async function dismissCharge(db: Pool, siteId: string, chargeEndedAt: Date) {
    if (!Number.isFinite(chargeEndedAt.getTime())) throw new VehicleSocValidationError('Invalid charge timestamp.');
    await withChargeLock(db, siteId, client => consume(client, siteId, chargeEndedAt));
}

export async function confirmCharge(db: Pool, siteId: string, jobId: string, input: ChargeConfirmation) {
    if (!Number.isFinite(input.recordedAt.getTime())) throw new VehicleSocValidationError('Invalid time.');
    if (input.requestedChargeEndedAt && !Number.isFinite(input.requestedChargeEndedAt.getTime())) {
        throw new VehicleSocValidationError('Invalid charge timestamp.');
    }
    return withChargeLock(db, siteId, async client => {
        const through = await dismissedThrough(client, siteId);
        const consumed = (end: Date) => through !== null && through.getTime() >= end.getTime();
        const skipped = { claimed: false, snapshot: null, socPct: null };
        if (input.requestedChargeEndedAt && consumed(input.requestedChargeEndedAt)) return skipped;
        const proposal = await input.resolveProposal();
        if (!proposal || consumed(proposal.chargeEndedAt)) return skipped;

        const snapshot = await recordAnchor(client, siteId, jobId, {
            socPct: proposal.socPct,
            unclampedSocPct: proposal.unclampedSocPct ?? null,
            source: 'detected_charge',
            confidence: 'anchored',
            recordedAt: input.recordedAt,
        }, proposal.chargeEndedAt);
        if (!snapshot) return { ...skipped, notFound: true };
        await consume(client, siteId, proposal.chargeEndedAt);
        return { claimed: true, snapshot, socPct: proposal.socPct };
    });
}
