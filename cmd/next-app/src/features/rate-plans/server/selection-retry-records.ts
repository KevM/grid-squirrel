import type { PoolClient } from 'pg';
import type { TariffSelectionRow, TariffSelectionScope, TariffSelectionVerificationRow } from '@/lib/db-types';

type Verification = Pick<TariffSelectionVerificationRow,
  'selection_id' | 'tariff_id' | 'tariff_content_hash' | 'effective_from' | 'effective_to' | 'verified_by_user_id'>;

// Run sequentially on the caller's transaction. Keep created_at_text for
// comparisons that must retain PostgreSQL's sub-millisecond precision.
export async function loadRetryRecords(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope,
  selectionIds: number[],
) {
  const selections = await client.query<TariffSelectionRow & { created_at_text?: string | null }>(
    `SELECT id, site_id, scope, tariff_id, effective_from::text, effective_to::text,
            source, choice_kind, candidate_kind, selected_by_user_id,
            urdb_label, utility_name, revision_start::text, export_rate_provenance,
            holidays_use_weekend, approximation_notes, selected_content_hash,
            restored_from_selection_id, review_hash, timeline_revision, created_at, created_at::text AS created_at_text
     FROM "TariffSelection"
     WHERE site_id = $1 AND scope = $2 AND id = ANY($3::int[])`,
    [siteId, scope, selectionIds]
  );
  const byId = new Map(selections.rows.map(row => [Number(row.id), row]));
  if (selectionIds.some(id => !byId.has(id))) return null;

  const verifications = await client.query<Verification>(
    `SELECT selection_id, tariff_id, tariff_content_hash, effective_from::text, effective_to::text, verified_by_user_id
     FROM "TariffSelectionVerification"
     WHERE selection_id = ANY($1::int[])`,
    [selectionIds]
  );
  const verificationById = new Map(verifications.rows.map(row => [Number(row.selection_id), row]));
  return { byId, verificationById, first: selections.rows[0] };
}

export function matchesVerification(
  row: Verification | undefined,
  required: boolean,
  userId: string,
  tariffId: number,
  contentHash: string | null,
  interval: { effectiveFrom: string; effectiveTo: string | null },
): boolean {
  if (!required) return !row;
  return !!row && row.verified_by_user_id === userId
    && Number(row.tariff_id) === tariffId
    && row.tariff_content_hash === contentHash
    && row.effective_from.slice(0, 10) === interval.effectiveFrom
    && (row.effective_to ? row.effective_to.slice(0, 10) : null) === interval.effectiveTo;
}
