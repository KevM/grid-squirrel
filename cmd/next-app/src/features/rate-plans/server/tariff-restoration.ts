import type { PoolClient } from 'pg';
import type { Tariff, TariffSelectionScope } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { type RestorationTargetSpanInput } from './tariff-selection';
import type { TariffReviewPlanSnapshot } from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays } from '@/lib/calendar-day';
import { decompileTariffToSeasons, type ExistingSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { hydrateTariffs } from './tariff-graph';
import { TariffNotFoundError } from './tariff-not-found';
import { maxEnd, spansOverlap, clipPeriod } from '../domain/period-dates';

interface OriginalRow {
  selection_id: number;
  effective_from: string;
  effective_to: string | null;
  original_tariff_id: number;
  original_selection_id: number | null;
}

export interface CapturedOriginalInterval {
  effectiveFrom: string;
  effectiveTo: string | null;
  originalTariffId: number;
  originalSelectionId: number | null;
}

function coalesceOriginalIntervals(intervals: CapturedOriginalInterval[]): CapturedOriginalInterval[] {
  const sorted = [...intervals].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const merged: CapturedOriginalInterval[] = [];
  for (const cur of sorted) {
    const prev = merged.at(-1);
    if (
      prev &&
      prev.effectiveTo !== null &&
      addCalendarDays(prev.effectiveTo, 1) === cur.effectiveFrom &&
      prev.originalTariffId === cur.originalTariffId &&
      prev.originalSelectionId === cur.originalSelectionId
    ) {
      prev.effectiveTo = cur.effectiveTo;
    } else {
      merged.push({ ...cur });
    }
  }
  return merged;
}

export async function collectReplacedOriginalsOnClient(
  client: Pick<PoolClient, 'query'>,
  existing: ExistingSpan[],
  effectiveFrom: string,
  effectiveTo: string | null
): Promise<CapturedOriginalInterval[]> {
  const overlapping = existing.filter(span =>
    spansOverlap(span.effectiveFrom, span.effectiveTo, effectiveFrom, effectiveTo)
  );
  if (overlapping.length === 0) return [];

  const selectionIdsToLookup = [
    ...new Set(
      overlapping
        .filter(span => span.source !== 'tesla' && span.selectionId !== null && span.selectionId !== undefined)
        .map(span => Number(span.selectionId))
    ),
  ];

  const originalsBySelection = new Map<number, CapturedOriginalInterval[]>();
  if (selectionIdsToLookup.length > 0) {
    const origRes = await client.query<OriginalRow>(
      `SELECT selection_id, effective_from::text, effective_to::text, original_tariff_id, original_selection_id
       FROM "TariffSelectionOriginal"
       WHERE selection_id = ANY($1::int[])
       ORDER BY effective_from ASC, id ASC`,
      [selectionIdsToLookup]
    );
    for (const row of origRes.rows) {
      const sid = Number(row.selection_id);
      const list = originalsBySelection.get(sid) ?? [];
      list.push({
        effectiveFrom: row.effective_from.slice(0, 10),
        effectiveTo: row.effective_to ? row.effective_to.slice(0, 10) : null,
        originalTariffId: Number(row.original_tariff_id),
        originalSelectionId: row.original_selection_id === null ? null : Number(row.original_selection_id),
      });
      originalsBySelection.set(sid, list);
    }
  }

  const captured: CapturedOriginalInterval[] = [];
  for (const span of overlapping) {
    const clipped = clipPeriod(span, effectiveFrom, effectiveTo);
    if (!clipped) continue;

    if (span.source === 'tesla') {
      captured.push({
        ...clipped,
        originalTariffId: span.tariffId,
        originalSelectionId: span.selectionId ?? null,
      });
      continue;
    }

    if (span.selectionId !== null && span.selectionId !== undefined) {
      const preserved = originalsBySelection.get(span.selectionId) ?? [];
      for (const orig of preserved) {
        const original = clipPeriod(orig, clipped.effectiveFrom, clipped.effectiveTo);
        if (!original) continue;
        captured.push({
          ...original,
          originalTariffId: orig.originalTariffId,
          originalSelectionId: orig.originalSelectionId,
        });
      }
    }
  }

  return coalesceOriginalIntervals(captured);
}

export async function storeSelectionOriginalsOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope,
  selectionId: number | null,
  originals: CapturedOriginalInterval[]
): Promise<void> {
  if (selectionId === null || originals.length === 0) return;
  for (const orig of originals) {
    await client.query(
      `INSERT INTO "TariffSelectionOriginal" (
         selection_id, site_id, scope, effective_from, effective_to, original_tariff_id, original_selection_id
       )
       VALUES ($1, $2, $3, $4::date, $5::date, $6, $7)`,
      [
        selectionId,
        siteId,
        scope,
        orig.effectiveFrom,
        orig.effectiveTo,
        orig.originalTariffId,
        orig.originalSelectionId,
      ]
    );
  }
}

function computeFallbackTariffHash(tariff: Tariff): string {
  const seasons = (tariff.seasons ?? []).map(s => ({
    name: s.name ?? 'Season',
    from_month: s.from_month,
    from_day: s.from_day,
    to_month: s.to_month,
    to_day: s.to_day,
    buy_rate: s.buy_rate,
    sell_rate: s.sell_rate,
    schedules: (s.schedules ?? []).map(sch => ({
      name: sch.name ?? 'OFF_PEAK',
      buy_rate: sch.buy_rate ?? s.buy_rate,
      sell_rate: sch.sell_rate ?? s.sell_rate,
      from_day_of_week: sch.from_day_of_week ?? 0,
      to_day_of_week: sch.to_day_of_week ?? 6,
      from_hour: sch.from_hour ?? 0,
      from_minute: sch.from_minute ?? 0,
      to_hour: sch.to_hour ?? 24,
      to_minute: sch.to_minute ?? 0,
    })),
  }));
  return tariffContentHash({ name: tariff.name ?? 'Rate Plan', seasons });
}

export async function loadRestorationTargets(
  queryable: Pick<PoolClient, 'query'>,
  siteId: string,
  scope: TariffSelectionScope,
  originalSelectionId: number,
  effectiveFrom: string,
  effectiveTo: string | null
): Promise<RestorationTargetSpanInput[]> {
  if (scope !== 'actual') return [];

  // Prefer the owning override. Older callers can supply the saved selection ID.
  async function originalsBy(column: 'selection_id' | 'original_selection_id') {
    const result = await queryable.query<OriginalRow>(
      `SELECT selection_id, effective_from::text, effective_to::text, original_tariff_id, original_selection_id
       FROM "TariffSelectionOriginal"
       WHERE site_id = $1 AND scope = $2 AND ${column} = $3
       ORDER BY effective_from ASC, id ASC`,
      [siteId, scope, originalSelectionId]
    );
    return result.rows;
  }
  let rows = await originalsBy('selection_id');
  if (!rows.length) rows = await originalsBy('original_selection_id');

  if (rows.length === 0) {
    const directSel = (await queryable.query<{
      id: number;
      tariff_id: number;
      effective_from: string;
      effective_to: string | null;
    }>(
      `SELECT id, tariff_id, effective_from::text, effective_to::text
       FROM "TariffSelection"
       WHERE id = $1 AND site_id = $2 AND scope = $3 AND source = 'tesla'`,
      [originalSelectionId, siteId, scope]
    )).rows;
    rows = directSel.map(r => ({
      selection_id: Number(r.id),
      effective_from: r.effective_from,
      effective_to: r.effective_to,
      original_tariff_id: Number(r.tariff_id),
      original_selection_id: Number(r.id),
    }));
  }

  const rawClipped = rows
    .map(r => {
      const rFrom = r.effective_from.slice(0, 10);
      const rTo = r.effective_to ? r.effective_to.slice(0, 10) : null;
      const range = clipPeriod({ effectiveFrom: rFrom, effectiveTo: rTo }, effectiveFrom, effectiveTo);
      if (!range) return null;
      return {
        segFrom: range.effectiveFrom,
        segTo: range.effectiveTo,
        originalTariffId: Number(r.original_tariff_id),
        originalSelectionId: r.original_selection_id === null ? Number(r.selection_id) : Number(r.original_selection_id),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => a.segFrom.localeCompare(b.segFrom) || a.originalTariffId - b.originalTariffId);

  const clipped: typeof rawClipped = [];
  for (const cur of rawClipped) {
    const prev = clipped.at(-1);
    if (
      prev &&
      prev.originalTariffId === cur.originalTariffId &&
      prev.originalSelectionId === cur.originalSelectionId &&
      (prev.segTo === null || cur.segFrom <= addCalendarDays(prev.segTo, 1))
    ) {
      prev.segTo = maxEnd(prev.segTo, cur.segTo);
    } else {
      clipped.push({ ...cur });
    }
  }

  if (clipped.length === 0) return [];
  const tariffMap = await hydrateTariffs(queryable, [...new Set(clipped.map(c => c.originalTariffId))]);

  return clipped.map(item => {
    const tariff = tariffMap.get(item.originalTariffId);
    if (!tariff) {
      throw new TariffNotFoundError(`Original Tesla tariff ${item.originalTariffId} not found`);
    }
    const contentHash = tariff.content_hash ?? computeFallbackTariffHash(tariff);
    const snapshot: TariffReviewPlanSnapshot = {
      tariffId: tariff.id,
      version: tariff.version ?? 1,
      periodId: null,
      selectionId: item.originalSelectionId,
      name: tariff.name || 'Tesla Rate Plan',
      utilityName: null,
      source: 'tesla',
      choiceKind: 'owner',
      urdbLabel: null,
      revisionStart: null,
      contentHash,
      exportRateProvenance: 'tesla',
      holidaysUseWeekendSchedule: true,
      seasons: decompileTariffToSeasons(tariff),
      approximationNotes: [],
      verification: null,
    };
    return {
      effectiveFrom: item.segFrom,
      effectiveTo: item.segTo,
      original: {
        originalSelectionId: item.originalSelectionId,
        tariffId: tariff.id,
        name: snapshot.name,
        version: snapshot.version,
        contentHash,
        effectiveFrom: item.segFrom,
        effectiveTo: item.segTo,
      },
      plan: snapshot,
    };
  });
}
