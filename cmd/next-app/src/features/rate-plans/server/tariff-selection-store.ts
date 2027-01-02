import type { PoolClient } from 'pg';
import type {
  ExportRateProvenance,
  TariffSelectionCandidateKind,
  TariffSelectionChoiceKind,
  TariffSelectionScope,
  TariffSelectionRow,
  TariffSource,
} from '@/lib/db-types';
import type { TariffApproximationNote } from '@/features/rate-plans/contracts/tariff-contract';

export interface InsertTariffSelectionParams {
  siteId: string;
  scope: TariffSelectionScope;
  tariffId: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  source: TariffSource;
  choiceKind: TariffSelectionChoiceKind;
  candidateKind: TariffSelectionCandidateKind;
  selectedByUserId: string | null;
  urdbLabel?: string | null;
  utilityName?: string | null;
  revisionStart?: string | null;
  exportRateProvenance: ExportRateProvenance;
  holidaysUseWeekend?: boolean;
  approximationNotes?: TariffApproximationNote[];
  selectedContentHash: string | null;
  restoredFromSelectionId?: number | null;
  reviewHash?: string | null;
  timelineRevision?: number | null;
}

export async function bumpSiteTimelineRevisionOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string
): Promise<number | null> {
  const res = await client.query<{ timeline_revision: string | number | null }>(
    `UPDATE "Site"
     SET timeline_revision = COALESCE(timeline_revision, 0) + 1
     WHERE id = $1
     RETURNING timeline_revision`,
    [siteId]
  );
  const val = res.rows[0]?.timeline_revision;
  return val !== undefined && val !== null ? Number(val) : null;
}

export async function stampSelectionTimelineRevisionOnClient(client: PoolClient, siteId: string, selectionIds: number[]): Promise<void> {
  const revision = await bumpSiteTimelineRevisionOnClient(client, siteId);
  if (revision !== null && selectionIds.length > 0) {
    await client.query(`UPDATE "TariffSelection" SET timeline_revision = $2 WHERE id = ANY($1::int[])`, [selectionIds, revision]);
  }
}

export async function insertTariffSelectionOnClient(
  client: Pick<PoolClient, 'query'>,
  params: InsertTariffSelectionParams
): Promise<number | null> {
  const res = await client.query<{ id: number }>(
    `INSERT INTO "TariffSelection" (
       site_id, scope, tariff_id, effective_from, effective_to,
       source, choice_kind, candidate_kind, selected_by_user_id,
       urdb_label, utility_name, revision_start, export_rate_provenance,
       holidays_use_weekend, approximation_notes, selected_content_hash,
       restored_from_selection_id, review_hash, timeline_revision
     )
     VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, $11, $12::date, $13, $14, $15::jsonb, $16, $17, $18, $19)
     RETURNING id`,
    [
      params.siteId,
      params.scope,
      params.tariffId,
      params.effectiveFrom,
      params.effectiveTo,
      params.source,
      params.choiceKind,
      params.candidateKind,
      params.selectedByUserId,
      params.urdbLabel ?? null,
      params.utilityName ?? null,
      params.revisionStart ?? null,
      params.exportRateProvenance,
      params.holidaysUseWeekend ?? true,
      JSON.stringify(params.approximationNotes ?? []),
      params.selectedContentHash,
      params.restoredFromSelectionId ?? null,
      params.reviewHash ?? null,
      params.timelineRevision ?? null,
    ]
  );
  return res.rows[0]?.id !== undefined ? Number(res.rows[0].id) : null;
}

export async function insertSelectionVerificationOnClient(
  client: Pick<PoolClient, 'query'>,
  params: {
    selectionId: number;
    siteId: string;
    scope: TariffSelectionScope;
    tariffId: number;
    tariffContentHash: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    verifiedByUserId: string;
  }
): Promise<number | null> {
  const res = await client.query<{ id: number }>(
    `INSERT INTO "TariffSelectionVerification" (
       selection_id, site_id, scope, tariff_id, tariff_content_hash,
       effective_from, effective_to, verified_by_user_id, verified_at
     )
     VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, now())
     RETURNING id`,
    [
      params.selectionId,
      params.siteId,
      params.scope,
      params.tariffId,
      params.tariffContentHash,
      params.effectiveFrom,
      params.effectiveTo,
      params.verifiedByUserId,
    ]
  );
  return res.rows[0]?.id !== undefined ? Number(res.rows[0].id) : null;
}

type SelectionMetadata = Pick<TariffSelectionRow,
  'urdb_label' | 'utility_name' | 'revision_start' | 'export_rate_provenance' | 'holidays_use_weekend' | 'approximation_notes'>;

export async function loadSelectionMetadata(client: Pick<PoolClient, 'query'>, selectionId: number | null | undefined) {
  if (selectionId == null) return undefined;
  const result = await client.query<SelectionMetadata>(
    `SELECT urdb_label, utility_name, revision_start::text, export_rate_provenance, holidays_use_weekend, approximation_notes
     FROM "TariffSelection" WHERE id = $1`,
    [selectionId]
  );
  return result.rows[0];
}
