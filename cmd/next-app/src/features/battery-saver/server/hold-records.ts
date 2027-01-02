import { startClaimKeySql } from './start-claim-key';
import { pool } from '@/lib/db';
import type { BatteryHoldMonitoring } from '@/features/battery-saver/domain/battery-hold-monitoring';
import type { BatteryHold } from '@/lib/db';

function mapRow(row: {
  started_by_user_id?: string | null;
  monitoring?: BatteryHoldMonitoring | null;
  restore_attempted_at?: Date | string | null;
  id: number; site_id: string | number; status: string; mode: string | null;
  original_reserve: number; target_reserve: number;
  parked_soc: number | string; baseline_load_w: number | string;
  restore_reason: string | null; created_at: string | Date;
  restored_at: string | Date | null; safety_expires_at: string | Date;
  acknowledged_at: string | Date | null;
  cancelled_observed_reserve: number | string | null;
}): BatteryHold {
  return {
    started_by_user_id: row.started_by_user_id ?? null,
    monitoring: row.monitoring ?? null,
    restore_attempted_at: row.restore_attempted_at ? new Date(row.restore_attempted_at) : null,
    id: Number(row.id),
    site_id: row.site_id.toString(),
    status: row.status as BatteryHold['status'],
    mode: (row.mode ?? 'auto') as BatteryHold['mode'],
    original_reserve: Number(row.original_reserve),
    target_reserve: Number(row.target_reserve),
    parked_soc: Number(row.parked_soc),
    baseline_load_w: Number(row.baseline_load_w),
    restore_reason: row.restore_reason as BatteryHold['restore_reason'],
    created_at: new Date(row.created_at),
    restored_at: row.restored_at === null ? null : new Date(row.restored_at),
    safety_expires_at: new Date(row.safety_expires_at),
    acknowledged_at: row.acknowledged_at == null ? null : new Date(row.acknowledged_at),
    cancelled_observed_reserve: row.cancelled_observed_reserve === null || row.cancelled_observed_reserve === undefined ? null : Number(row.cancelled_observed_reserve),
  };
}


type Scope = { siteId: string } | { claimKey: string };

async function latestHold(scope: Scope, state: 'active' | 'restored'): Promise<BatteryHold | null> {
  const bySite = 'siteId' in scope;
  const source = bySite
    ? 'WHERE h.site_id = $1'
    : `JOIN "Site" s ON s.id = h.site_id WHERE ${startClaimKeySql('s')} = $1`;
  const filter = state === 'active'
    ? "h.status = 'active' ORDER BY h.created_at DESC"
    : "h.status = 'restored' AND h.restored_at IS NOT NULL ORDER BY h.restored_at DESC, h.id DESC";
  const { rows } = await pool.query(`SELECT h.* FROM "BatteryHold" h ${source} AND ${filter} LIMIT 1`,
    [bySite ? scope.siteId : scope.claimKey]);
  return rows.length ? mapRow(rows[0]) : null;
}

export const getActiveHold = (siteId: string) => latestHold({ siteId }, 'active');
export const getLatestRestoredHold = (siteId: string) => latestHold({ siteId }, 'restored');
export const getActiveHoldForClaim = (claimKey: string) => latestHold({ claimKey }, 'active');
export const getLatestRestoredHoldForClaim = (claimKey: string) => latestHold({ claimKey }, 'restored');

export async function getAllActiveHolds(): Promise<BatteryHold[]> {
  const { rows } = await pool.query(`
    SELECT * FROM "BatteryHold" WHERE status = 'active' ORDER BY created_at ASC
  `);
  return rows.map(mapRow);
}

export async function createHold(params: {
  siteId: string; originalReserve: number; targetReserve: number;
  parkedSoc: number; baselineLoadW: number; safetyExpiresAt: Date;
  mode?: 'auto' | 'timer';
  startedByUserId?: string;
}): Promise<BatteryHold> {
  // Share the activity registration lock, before allocating/inserting a new
  // hold. The CTE keeps the site lock until this statement commits.
  const { rows } = await pool.query(`
    WITH locked_site AS (
      SELECT id FROM "Site" WHERE id = $1 FOR NO KEY UPDATE
    )
    INSERT INTO "BatteryHold"
      (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at, mode, started_by_user_id)
    SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM locked_site
    RETURNING *
  `, [
    params.siteId, params.originalReserve, params.targetReserve,
    params.parkedSoc, params.baselineLoadW, params.safetyExpiresAt,
    params.mode ?? 'auto', params.startedByUserId ?? null,
  ]);
  return mapRow(rows[0]);
}

export async function recordMonitoring(id: number, monitoring: BatteryHoldMonitoring): Promise<void> {
  await pool.query(`UPDATE "BatteryHold" SET monitoring = $2::jsonb
    WHERE id = $1 AND status = 'active'
      AND (monitoring IS NULL OR monitoring->>'checked_at' <= $3)`,
  [id, JSON.stringify(monitoring), monitoring.checked_at]);
}

export async function getLatestCancelledUnacked(siteId: string): Promise<BatteryHold | null> {
  const { rows } = await pool.query(`
    SELECT * FROM "BatteryHold"
    WHERE site_id = $1 AND status = 'cancelled'
      AND restore_reason = 'reserve_changed' AND acknowledged_at IS NULL
    ORDER BY restored_at DESC NULLS LAST, created_at DESC
    LIMIT 1
  `, [siteId]);
  return rows.length ? mapRow(rows[0]) : null;
}

export async function acknowledge(id: number): Promise<void> {
  await pool.query(`UPDATE "BatteryHold" SET acknowledged_at = now() WHERE id = $1`, [id]);
}
