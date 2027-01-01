import { billingOwnerSql } from '@/lib/utility-service-billing';
import type { PoolClient } from 'pg';
import type { TariffSelectionScope } from '@/lib/db-types';
import { type ExistingTimelineSpanInput } from './tariff-selection';
import type { TariffRestorationOriginalRef, TariffReviewPlanSnapshot } from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays } from '@/lib/calendar-day';
import { buildSnapshotFromRow, type PeriodQueryRow } from './timeline-response';
import { hydrateTariffs } from './tariff-graph';
import { clipPeriod } from '../domain/period-dates';

export async function loadScopePeriodRows(
  queryable: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope
): Promise<PeriodQueryRow[]> {
  const table = scope === 'actual' ? '"TariffEffectivePeriod"' : '"TariffReferencePeriod"';
  const anchorSelect = scope === 'actual'
    ? `us.start_source, us.start_date::text AS anchor_start,
       EXISTS (SELECT 1 FROM "TariffUrdbSource" oh WHERE oh.tariff_id = p.tariff_id AND oh.role = 'owner_history') AS owner_history,`
    : `NULL::text AS start_source, NULL::text AS anchor_start, FALSE AS owner_history,`;
  const anchorJoin = scope === 'actual'
    ? `LEFT JOIN "TariffUrdbSource" us ON us.tariff_id = p.tariff_id AND us.role = 'tesla_anchor'`
    : '';
  const pubRoles = scope === 'actual'
    ? `('estimated_actual', 'owner_selection')`
    : `('estimated_reference', 'owner_selection')`;
  const order = scope === 'actual' ? 'DESC' : 'ASC';

  const res = await queryable.query<PeriodQueryRow>(
    `SELECT p.id AS period_id, p.tariff_id, p.effective_from::text, p.effective_to::text,
            p.source, p.updated_by_user_id, COALESCE(u.email, u.tesla_email) AS updated_by_email,
            t.name, t.version, t.content_hash,
            ${anchorSelect}
            p.selection_id,
            sel.choice_kind,
            sel.candidate_kind,
            sel.selected_by_user_id,
            COALESCE(sel.urdb_label, pub_us.urdb_label) AS urdb_label,
            sel.utility_name,
            COALESCE(sel.revision_start::text, pub_us.revision_start::text) AS revision_start,
            sel.export_rate_provenance,
            sel.holidays_use_weekend,
            sel.approximation_notes,
            ver.verified_at,
            ver.verified_by_user_id,
            COALESCE(vu.email, vu.tesla_email) AS verified_by_email,
            ver.tariff_id AS verified_tariff_id,
            ver.tariff_content_hash AS verified_content_hash,
            ver.effective_from::text AS verified_effective_from,
            ver.effective_to::text AS verified_effective_to
     FROM ${table} p
     JOIN "Tariff" t ON t.id = p.tariff_id
     ${anchorJoin}
     LEFT JOIN "TariffUrdbSource" pub_us ON pub_us.tariff_id = p.tariff_id AND pub_us.role IN ${pubRoles}
     LEFT JOIN "TariffSelection" sel ON sel.id = p.selection_id
     LEFT JOIN "TariffSelectionVerification" ver
       ON ver.selection_id = p.selection_id
      AND ver.tariff_id = p.tariff_id
      AND t.content_hash IS NOT NULL
      AND ver.tariff_content_hash = t.content_hash
      AND ver.effective_from = p.effective_from
      AND ver.effective_to IS NOT DISTINCT FROM p.effective_to
     LEFT JOIN "User" vu ON vu.id = ver.verified_by_user_id
     LEFT JOIN "User" u ON u.id = COALESCE(sel.selected_by_user_id, p.updated_by_user_id)
     WHERE ${billingOwnerSql('p')}
     ORDER BY p.effective_from ${order}, p.id ${order}`,
    [siteId]
  );
  return res.rows;
}

interface ScopeSelectionOriginalEntry {
  effectiveFrom: string;
  effectiveTo: string | null;
  ref: TariffRestorationOriginalRef;
}

function partitionPeriodSpanWithOriginals(
  effectiveFrom: string,
  effectiveTo: string | null,
  plan: TariffReviewPlanSnapshot,
  origCandidates: ScopeSelectionOriginalEntry[]
): ExistingTimelineSpanInput[] {
  const overlapping = origCandidates.flatMap(original => {
    const range = clipPeriod(original, effectiveFrom, effectiveTo);
    return range ? [{ ...range, ref: original.ref }] : [];
  });
  if (overlapping.length === 0) {
    return [{ effectiveFrom, effectiveTo, plan }];
  }

  const starts = new Set<string>([effectiveFrom]);
  for (const clipped of overlapping) {
    starts.add(clipped.effectiveFrom);
    if (clipped.effectiveTo !== null && (effectiveTo === null || clipped.effectiveTo < effectiveTo)) {
      starts.add(addCalendarDays(clipped.effectiveTo, 1));
    }
  }

  const sortedStarts = [...starts].sort((a, b) => a.localeCompare(b));
  const out: ExistingTimelineSpanInput[] = [];
  for (let i = 0; i < sortedStarts.length; i++) {
    const segFrom = sortedStarts[i];
    const segTo = i + 1 < sortedStarts.length ? addCalendarDays(sortedStarts[i + 1], -1) : effectiveTo;
    if (segTo !== null && segFrom > segTo) continue;
    const matchingOrig = overlapping.find(
      o => o.effectiveFrom <= segFrom && (o.effectiveTo === null || o.effectiveTo >= segFrom)
    );
    out.push({
      effectiveFrom: segFrom,
      effectiveTo: segTo,
      plan,
      preservedTeslaOriginal: matchingOrig
        ? {
            ...matchingOrig.ref,
            effectiveFrom: segFrom,
            effectiveTo: segTo,
          }
        : null,
    });
  }
  return out;
}

export async function loadScopeSelectionSpans(
  queryable: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope,
  viewerUserId: string | null
): Promise<ExistingTimelineSpanInput[]> {
  const rows = await loadScopePeriodRows(queryable, siteId, scope);
  if (rows.length === 0) return [];
  const tariffIds = [...new Set(rows.map(r => Number(r.tariff_id)))];
  const selectionIds = [...new Set(
    rows
      .filter(r => r.selection_id !== undefined && r.selection_id !== null)
      .map(r => Number(r.selection_id))
  )];
  // Sequential, not Promise.all: `queryable` may be one transaction client, and pg deprecates
  // overlapping queries on a single client (removed in pg@9).
  const tariffMap = await hydrateTariffs(queryable, tariffIds);
  const utilityRes = await queryable.query<{ urdb_utility: string | null }>(
    'SELECT urdb_utility FROM "SiteUtility" WHERE site_id = $1',
    [siteId]
  );
  const originalsRes = await (
    selectionIds.length > 0
      ? queryable.query<{
          selection_id: number;
          effective_from: string;
          effective_to: string | null;
          original_tariff_id: number;
          original_selection_id: number | null;
          name: string;
          version: number;
          content_hash: string | null;
        }>(
          `SELECT o.selection_id, o.effective_from::text, o.effective_to::text,
                  o.original_tariff_id, o.original_selection_id,
                  t.name, t.version, t.content_hash
           FROM "TariffSelectionOriginal" o
           JOIN "Tariff" t ON t.id = o.original_tariff_id
           WHERE o.selection_id = ANY($1::int[])
           ORDER BY o.effective_from ASC, o.id ASC`,
          [selectionIds]
        )
      : Promise.resolve({ rows: [] })
  );
  const defaultUtilityName = utilityRes.rows[0]?.urdb_utility ?? null;

  const originalsBySelection = new Map<number, ScopeSelectionOriginalEntry[]>();
  for (const orig of originalsRes.rows) {
    const sid = Number(orig.selection_id);
    const list = originalsBySelection.get(sid) ?? [];
    const from = orig.effective_from.slice(0, 10);
    const to = orig.effective_to ? orig.effective_to.slice(0, 10) : null;
    list.push({
      effectiveFrom: from,
      effectiveTo: to,
      ref: {
        // Expose the owning override selection_id so restoring always recovers every replaced interval under this override.
        originalSelectionId: sid,
        tariffId: Number(orig.original_tariff_id),
        name: orig.name,
        version: Number(orig.version),
        contentHash: orig.content_hash,
        effectiveFrom: from,
        effectiveTo: to,
      },
    });
    originalsBySelection.set(sid, list);
  }

  return [...rows]
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from) || Number(a.period_id) - Number(b.period_id))
    .flatMap(row => {
      const effectiveFrom = row.effective_from.slice(0, 10);
      const effectiveTo = row.effective_to ? row.effective_to.slice(0, 10) : null;
      const plan = buildSnapshotFromRow(row, tariffMap.get(Number(row.tariff_id)), viewerUserId, defaultUtilityName);
      const origCandidates = plan.selectionId !== null ? (originalsBySelection.get(plan.selectionId) ?? []) : [];
      return partitionPeriodSpanWithOriginals(effectiveFrom, effectiveTo, plan, origCandidates);
    });
}
