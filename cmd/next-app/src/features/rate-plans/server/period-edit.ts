import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import type { ExportRateProvenance } from '@/lib/db-types';
import { SiteRepo } from '@/lib/site-repo';
import type { TariffApproximationNote } from '@/features/rate-plans/contracts/tariff-contract';
import { siteLocalDateString } from '@/lib/calendar-day';
import {
  isProtectedSpan,
  MAX_EFFECTIVE_PERIODS_PER_SITE,
  TariffValidationError,
  type ExistingSpan,
  type SpanMutationPlan,
} from '@/features/rate-plans/domain/tariff-timeline';
import { parseApproximationNotes } from './timeline-response';
import { countProtectedResultingSpans } from './tariff-period-store';
import { bumpSiteTimelineRevisionOnClient } from './tariff-selection-store';
import { TariffNotFoundError } from './tariff-not-found';
import { spansOverlap } from '../domain/period-dates';
import { tryRollback } from '@/lib/pg-transaction';

/** Every direct period edit holds the site lock through revision stamping. */
export async function editPeriod<T>(siteId: string, edit: (client: PoolClient, today: string) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  let result: T;
  try {
    await client.query('BEGIN');
    const site = await client.query<{ timezone: string }>(
      'SELECT timezone FROM "Site" WHERE id = $1 FOR UPDATE',
      [siteId]
    );
    if (!site.rows[0]) throw new TariffNotFoundError('Site not found');
    result = await edit(client, siteLocalDateString(new Date(), site.rows[0].timezone || 'UTC'));
    await bumpSiteTimelineRevisionOnClient(client, siteId);
    await client.query('COMMIT');
  } catch (error) {
    discard = !await tryRollback(client);
    throw error;
  } finally {
    client.release(discard);
  }
  new SiteRepo().invalidateCache(siteId);
  return result;
}

export function assertCanDeletePeriod(target: ExistingSpan | undefined) {
  if (target?.source !== 'estimated') return;
  if (!isProtectedSpan(target)) {
    throw new TariffValidationError('Estimated rate plans fill days without a plan. Add your rate plan to replace one.');
  }
  throw new TariffValidationError('Public rate plan selections cannot be deleted directly. Restore or replace the plan in review.');
}

export function assertPeriodLimit(existing: ExistingSpan[], plan: SpanMutationPlan) {
  if (countProtectedResultingSpans(existing, plan) > MAX_EFFECTIVE_PERIODS_PER_SITE) {
    throw new TariffValidationError(`Cannot exceed ${MAX_EFFECTIVE_PERIODS_PER_SITE} effective periods per site`);
  }
}

export interface ProtectedPublicPatchMetadata {
  urdbLabel: string | null;
  utilityName: string | null;
  revisionStart: string | null;
  exportRateProvenance: ExportRateProvenance;
  holidaysUseWeekend: boolean;
  approximationNotes: TariffApproximationNote[];
  contentHash: string | null;
}

export function publicSelectionFields(metadata: ProtectedPublicPatchMetadata) {
  const { urdbLabel, utilityName, revisionStart, exportRateProvenance, holidaysUseWeekend, approximationNotes } = metadata;
  return { urdbLabel, utilityName, revisionStart, exportRateProvenance, holidaysUseWeekend, approximationNotes };
}

export function assertLegacyMutationPreservesProtectedSpans(
  spans: ExistingSpan[],
  effectiveFrom: string,
  effectiveTo: string | null
): void {
  const overlapsProtected = spans.some(
    span => spansOverlap(span.effectiveFrom, span.effectiveTo, effectiveFrom, effectiveTo) && isProtectedSpan(span)
  );
  if (overlapsProtected) {
    throw new TariffValidationError(
      'This date range includes a protected rate plan selection. Review the change before replacing it.'
    );
  }
}

export async function loadProtectedTeslaSelectionMetadata(
  client: Pick<PoolClient, 'query'>,
  selectionId: number | null | undefined
): Promise<{ candidateKind: 'tesla_sync' | 'restore_tesla'; restoredFromSelectionId: number | null }> {
  if (selectionId === null || selectionId === undefined) {
    return { candidateKind: 'tesla_sync', restoredFromSelectionId: null };
  }
  const selRes = await client.query<{
    candidate_kind: string;
    restored_from_selection_id: number | null;
  }>(
    `SELECT candidate_kind, restored_from_selection_id FROM "TariffSelection" WHERE id = $1`,
    [selectionId]
  );
  const row = selRes.rows[0];
  if (row?.candidate_kind === 'restore_tesla') {
    return {
      candidateKind: 'restore_tesla',
      restoredFromSelectionId: row.restored_from_selection_id === null ? null : Number(row.restored_from_selection_id),
    };
  }
  return { candidateKind: 'tesla_sync', restoredFromSelectionId: null };
}

export async function loadProtectedPublicPatchMetadata(
  client: Pick<PoolClient, 'query'>,
  selectionId: number | null | undefined,
  tariffId: number
): Promise<ProtectedPublicPatchMetadata> {
  const hashRes = await client.query<{ content_hash: string | null }>(
    'SELECT content_hash FROM "Tariff" WHERE id = $1',
    [tariffId]
  );
  const contentHash = hashRes.rows[0]?.content_hash ?? null;
  if (selectionId === null || selectionId === undefined) {
    return {
      urdbLabel: null,
      utilityName: null,
      revisionStart: null,
      exportRateProvenance: 'published',
      holidaysUseWeekend: true,
      approximationNotes: [],
      contentHash,
    };
  }
  const selRes = await client.query<{
    urdb_label: string | null;
    utility_name: string | null;
    revision_start: string | null;
    export_rate_provenance: ExportRateProvenance;
    holidays_use_weekend: boolean;
    approximation_notes: unknown;
  }>(
    `SELECT urdb_label, utility_name, revision_start::text, export_rate_provenance, holidays_use_weekend, approximation_notes
     FROM "TariffSelection" WHERE id = $1`,
    [selectionId]
  );
  const row = selRes.rows[0];
  return {
    urdbLabel: row?.urdb_label ?? null,
    utilityName: row?.utility_name ?? null,
    revisionStart: row?.revision_start ? row.revision_start.slice(0, 10) : null,
    exportRateProvenance: row?.export_rate_provenance ?? 'published',
    holidaysUseWeekend: row?.holidays_use_weekend ?? true,
    approximationNotes: parseApproximationNotes(row?.approximation_notes),
    contentHash,
  };
}
