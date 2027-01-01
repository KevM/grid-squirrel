import type { PoolClient } from 'pg';
import type { TariffSelectionRow, TariffSelectionScope, TariffSource } from '@/lib/db-types';
import {
  type CandidateRevision,
  type ExistingTimelineSpanInput,
  type RestorationTargetSpanInput,
} from './tariff-selection';
import type { TariffReviewPlanSnapshot, TariffSelectionCommit } from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays } from '@/lib/calendar-day';
import { type ExistingSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { parseApproximationNotes } from './timeline-response';
import { loadExistingSpans } from './tariff-period-store';
import { spansOverlap } from '../domain/period-dates';
import { type ApplyTariffSelectionResult } from './apply-selection';

async function hasNewerTimelineActivityOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope,
  maxMatchedSelectionId: number,
  selectionCreatedAt: Date | string,
  matchedSelectionIds: number[],
  selectionTimelineRevision: number | null
): Promise<boolean> {
  const maxSelRes = await client.query<{ max_id: number | null }>(
    `SELECT MAX(id)::int AS max_id FROM "TariffSelection" WHERE site_id = $1 AND scope = $2`,
    [siteId, scope]
  );
  const maxId = maxSelRes.rows[0]?.max_id;
  if (maxId === undefined || maxId === null || Number(maxId) !== maxMatchedSelectionId) {
    return true;
  }

  const siteRevRes = await client.query<{ timeline_revision: string | number | null }>(
    'SELECT timeline_revision FROM "Site" WHERE id = $1',
    [siteId]
  );
  const siteRevision = siteRevRes.rows[0]?.timeline_revision;
  if (
    siteRevision !== undefined &&
    siteRevision !== null &&
    selectionTimelineRevision !== null &&
    Number(siteRevision) !== Number(selectionTimelineRevision)
  ) {
    return true;
  }

  const createdIso = typeof selectionCreatedAt === 'string'
    ? selectionCreatedAt
    : selectionCreatedAt instanceof Date
      ? selectionCreatedAt.toISOString()
      : new Date(selectionCreatedAt).toISOString();

  const periodTable = scope === 'actual' ? '"TariffEffectivePeriod"' : '"TariffReferencePeriod"';
  const newerPeriod = await client.query<{ id: number }>(
    `SELECT id FROM ${periodTable}
     WHERE site_id = $1 AND created_at > $2::timestamptz
       AND (selection_id IS NULL OR NOT (selection_id = ANY($3::int[])))
     LIMIT 1`,
    [siteId, createdIso, matchedSelectionIds]
  );
  if ((newerPeriod.rows?.length ?? 0) > 0) {
    return true;
  }

  const newerUtility = await client.query<{ site_id: string }>(
    `SELECT site_id FROM "SiteUtility" WHERE site_id = $1 AND updated_at > $2::timestamptz LIMIT 1`,
    [siteId, createdIso]
  );
  if ((newerUtility.rows?.length ?? 0) > 0) {
    return true;
  }

  if (scope === 'actual') {
    const newerTesla = await client.query<{ id: number }>(
      `SELECT id FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' AND updated::timestamptz > $2::timestamptz LIMIT 1`,
      [siteId, createdIso]
    );
    if ((newerTesla.rows?.length ?? 0) > 0) {
      return true;
    }
  }

  return false;
}

function coalesceContiguousSelectionSpans(
  spans: ExistingSpan[],
  effectiveFrom: string,
  effectiveTo: string | null,
  expectedSource: TariffSource
): { selectionId: number; tariffId: number } | null {
  if (spans.length === 0) return null;
  const sorted = [...spans].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const first = sorted[0];
  if (
    first.selectionId === null ||
    first.selectionId === undefined ||
    first.source !== expectedSource ||
    first.choiceKind !== 'owner' ||
    first.effectiveFrom !== effectiveFrom
  ) {
    return null;
  }
  const selectionId = first.selectionId;
  const tariffId = first.tariffId;

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    if (
      cur.selectionId !== selectionId ||
      cur.tariffId !== tariffId ||
      cur.source !== expectedSource ||
      cur.choiceKind !== 'owner'
    ) {
      return null;
    }
    if (i > 0) {
      const prev = sorted[i - 1];
      if (prev.effectiveTo === null || addCalendarDays(prev.effectiveTo, 1) !== cur.effectiveFrom) {
        return null;
      }
    }
  }

  if (sorted[sorted.length - 1].effectiveTo !== effectiveTo) {
    return null;
  }
  return { selectionId, tariffId };
}

export async function findIdempotentRetryOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  userId: string,
  commit: TariffSelectionCommit,
  candidatePlan: TariffReviewPlanSnapshot | null,
  existingSpans: ExistingTimelineSpanInput[],
  restorationTargets: RestorationTargetSpanInput[],
  candidateRevisions?: readonly CandidateRevision[]
): Promise<ApplyTariffSelectionResult | null> {
  const { scope, effectiveFrom, effectiveTo, candidate, verifiedAgainstBill } = commit;
  const currentSpans = await loadExistingSpans(client, siteId, scope);

  if (candidate.kind === 'restore_tesla') {
    if (restorationTargets.length === 0) return null;
    const matchedSpans: Array<{ span: ExistingSpan; target: RestorationTargetSpanInput }> = [];
    for (const target of restorationTargets) {
      const match = currentSpans.find(
        s =>
          s.effectiveFrom === target.effectiveFrom &&
          s.effectiveTo === target.effectiveTo &&
          s.tariffId === target.original.tariffId &&
          s.source === 'tesla' &&
          s.choiceKind === 'owner' &&
          s.selectionId !== null &&
          s.selectionId !== undefined
      );
      if (!match) return null;
      matchedSpans.push({ span: match, target });
    }

    const matchedSelectionIds = [...new Set(matchedSpans.map(m => Number(m.span.selectionId)))];
    const selRes = await client.query<TariffSelectionRow & { created_at_text?: string | null }>(
      `SELECT id, site_id, scope, tariff_id, effective_from::text, effective_to::text,
              source, choice_kind, candidate_kind, selected_by_user_id,
              urdb_label, utility_name, revision_start::text, export_rate_provenance,
              holidays_use_weekend, approximation_notes, selected_content_hash,
              restored_from_selection_id, review_hash, timeline_revision, created_at, created_at::text AS created_at_text
       FROM "TariffSelection"
       WHERE site_id = $1 AND scope = $2 AND id = ANY($3::int[])`,
      [siteId, scope, matchedSelectionIds]
    );
    if (selRes.rows.length !== matchedSelectionIds.length) return null;

    const firstCreatedMs = new Date(selRes.rows[0].created_at).getTime();
    const firstTimelineRevision =
      selRes.rows[0].timeline_revision !== undefined && selRes.rows[0].timeline_revision !== null
        ? Number(selRes.rows[0].timeline_revision)
        : null;

    for (const m of matchedSpans) {
      const sel = selRes.rows.find(r => Number(r.id) === Number(m.span.selectionId));
      if (!sel) return null;
      if (sel.selected_by_user_id !== userId) return null;
      if (sel.choice_kind !== 'owner' || sel.candidate_kind !== 'restore_tesla') return null;
      if (sel.review_hash === null || sel.review_hash === undefined || sel.review_hash !== commit.expectedReviewHash) {
        return null;
      }
      if (new Date(sel.created_at).getTime() !== firstCreatedMs) return null;
      const selRev =
        sel.timeline_revision !== undefined && sel.timeline_revision !== null
          ? Number(sel.timeline_revision)
          : null;
      if (selRev !== firstTimelineRevision) return null;
      if (Number(sel.restored_from_selection_id) !== candidate.originalSelectionId) return null;
      if (sel.effective_from.slice(0, 10) !== m.target.effectiveFrom) return null;
      const selTo = sel.effective_to ? sel.effective_to.slice(0, 10) : null;
      if (selTo !== m.target.effectiveTo) return null;
      if (sel.selected_content_hash !== m.target.original.contentHash) return null;
    }

    const verRes = await client.query<{
      selection_id: number;
      tariff_id: number;
      tariff_content_hash: string;
      effective_from: string;
      effective_to: string | null;
      verified_by_user_id: string | null;
    }>(
      `SELECT selection_id, tariff_id, tariff_content_hash, effective_from::text, effective_to::text, verified_by_user_id
       FROM "TariffSelectionVerification"
       WHERE selection_id = ANY($1::int[])`,
      [matchedSelectionIds]
    );

    if (verifiedAgainstBill) {
      for (const m of matchedSpans) {
        const ver = verRes.rows.find(v => Number(v.selection_id) === Number(m.span.selectionId));
        if (!ver) return null;
        if (ver.verified_by_user_id !== userId) return null;
        if (Number(ver.tariff_id) !== m.target.original.tariffId) return null;
        if (ver.tariff_content_hash !== m.target.original.contentHash) return null;
        if (ver.effective_from.slice(0, 10) !== m.target.effectiveFrom) return null;
        const vTo = ver.effective_to ? ver.effective_to.slice(0, 10) : null;
        if (vTo !== m.target.effectiveTo) return null;
      }
    } else if (verRes.rows.length > 0) {
      return null;
    }

    const maxSelectionId = Math.max(...matchedSelectionIds);
    if (
      await hasNewerTimelineActivityOnClient(
        client,
        siteId,
        scope,
        maxSelectionId,
        selRes.rows[0].created_at_text ?? selRes.rows[0].created_at,
        matchedSelectionIds,
        firstTimelineRevision
      )
    ) {
      return null;
    }

    return {
      selectionIds: matchedSelectionIds,
      tariffIds: [...new Set(matchedSpans.map(m => m.target.original.tariffId))],
      createdNewTariffVersion: false,
      unchanged: true,
      reattributionRange: null,
    };
  }

  if (!candidatePlan) return null;
  const revisions = candidateRevisions ?? [{ effectiveFrom, effectiveTo, plan: candidatePlan }];
  const matches = [];
  for (const revision of revisions) {
    const overlapping = currentSpans.filter(span =>
      spansOverlap(span.effectiveFrom, span.effectiveTo, revision.effectiveFrom, revision.effectiveTo)
    );
    const coalesced = coalesceContiguousSelectionSpans(overlapping, revision.effectiveFrom, revision.effectiveTo, revision.plan.source);
    if (!coalesced) return null;
    matches.push({ revision, coalesced });
  }
  const selectionIds = matches.map(match => match.coalesced.selectionId);

  const selRes = await client.query<TariffSelectionRow & { created_at_text?: string | null }>(
    `SELECT id, site_id, scope, tariff_id, effective_from::text, effective_to::text,
            source, choice_kind, candidate_kind, selected_by_user_id,
            urdb_label, utility_name, revision_start::text, export_rate_provenance,
            holidays_use_weekend, approximation_notes, selected_content_hash,
            restored_from_selection_id, review_hash, timeline_revision, created_at, created_at::text AS created_at_text
     FROM "TariffSelection"
     WHERE site_id = $1 AND scope = $2 AND id = ANY($3::int[])`,
    [siteId, scope, selectionIds]
  );
  const reviewed = [];
  for (const { revision, coalesced } of matches) {
    const { effectiveFrom, effectiveTo, plan: candidatePlan } = revision;
    if (existingSpans.some(span => span.plan.selectionId === coalesced.selectionId && span.plan.name !== candidatePlan.name)) {
      return null;
    }
    const sel = selRes.rows.find(row => Number(row.id) === coalesced.selectionId);
    if (!sel || sel.selected_by_user_id !== userId || sel.choice_kind !== 'owner' || sel.candidate_kind !== candidate.kind) {
      return null;
    }
    if (sel.review_hash === commit.expectedReviewHash) reviewed.push(sel);

    if (sel.effective_from.slice(0, 10) !== effectiveFrom) return null;
    const selTo = sel.effective_to ? sel.effective_to.slice(0, 10) : null;
    if (selTo !== effectiveTo) return null;
    if (sel.selected_content_hash !== candidatePlan.contentHash) return null;
    if ((sel.urdb_label ?? null) !== candidatePlan.urdbLabel) return null;
    if ((sel.utility_name ?? null) !== candidatePlan.utilityName) return null;
    const selRev = sel.revision_start ? sel.revision_start.slice(0, 10) : null;
    if (selRev !== candidatePlan.revisionStart) return null;
    if (sel.export_rate_provenance !== candidatePlan.exportRateProvenance) return null;
    if (Boolean(sel.holidays_use_weekend) !== candidatePlan.holidaysUseWeekendSchedule) return null;
    if (
      JSON.stringify(parseApproximationNotes(sel.approximation_notes)) !==
      JSON.stringify(candidatePlan.approximationNotes)
    ) {
      return null;
    }

    const verRes = await client.query<{
      tariff_id: number;
      tariff_content_hash: string;
      effective_from: string;
      effective_to: string | null;
      verified_by_user_id: string | null;
    }>(
      `SELECT tariff_id, tariff_content_hash, effective_from::text, effective_to::text, verified_by_user_id
       FROM "TariffSelectionVerification"
       WHERE selection_id = $1`,
      [coalesced.selectionId]
    );
    const ver = verRes.rows[0];
    if (verifiedAgainstBill) {
      if (!ver) return null;
      if (ver.verified_by_user_id !== userId) return null;
      if (Number(ver.tariff_id) !== coalesced.tariffId) return null;
      if (ver.tariff_content_hash !== candidatePlan.contentHash) return null;
      if (ver.effective_from.slice(0, 10) !== effectiveFrom) return null;
      const vTo = ver.effective_to ? ver.effective_to.slice(0, 10) : null;
      if (vTo !== effectiveTo) return null;
    } else if (ver) {
      return null;
    }

  }

  // A batch may have left an already-identical revision untouched. Any such selection must
  // predate the rows written by this review, which all share the same timeline revision.
  const first = reviewed.reduce<typeof reviewed[number] | undefined>(
    (earliest, row) => !earliest || Number(row.id) < Number(earliest.id) ? row : earliest, undefined
  );
  if (!first) return null;
  const reviewedIds = new Set(reviewed.map(row => Number(row.id)));
  const selectionTimelineRevision = first.timeline_revision == null ? null : Number(first.timeline_revision);
  if (reviewed.some(row => (row.timeline_revision == null ? null : Number(row.timeline_revision)) !== selectionTimelineRevision)
    || selectionIds.some(id => id > Number(first.id) && !reviewedIds.has(id))) {
    return null;
  }

  if (await hasNewerTimelineActivityOnClient(
    client,
    siteId,
    scope,
    Math.max(...reviewedIds),
    first.created_at_text ?? first.created_at,
    selectionIds,
    selectionTimelineRevision
  )) {
    return null;
  }

  return {
    selectionIds,
    tariffIds: [...new Set(matches.map(match => match.coalesced.tariffId))],
    createdNewTariffVersion: false,
    unchanged: true,
    reattributionRange: null,
  };
}
