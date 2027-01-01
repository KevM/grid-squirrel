import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import type { TariffSelectionScope } from '@/lib/db-types';
import { buildDefaultTariff, tariffContentHash } from '@/lib/importer/tariff-parser';
import { type ExistingTimelineSpanInput, type RestorationTargetSpanInput } from './tariff-selection';
import type { TariffSelectionRequest } from '@/features/rate-plans/contracts/tariff-contract';
import { compileSeasonsToParsedTariff } from '@/features/rate-plans/domain/tariff-timeline';
import { actualSellRateForDate, averageSell } from '../domain/effective-period';
import { hydrateTariffs } from './tariff-graph';
import { loadExistingSpans } from './tariff-period-store';
import { loadScopeSelectionSpans } from './selection-spans';
import { loadRestorationTargets } from './tariff-restoration';
import { planNameTakenAfterReplacement } from './apply-selection';
import { roundRate } from '../domain/rate-precision';

import type { SitePublicConversionContext } from './selection-candidates';

export interface SelectionTimelineSnapshot {
  fallbackSellRate: number;
  hasTeslaSellFallback: boolean;
  comparisonSellRates?: ReadonlyMap<string, number | null>;
  existingSpans: ExistingTimelineSpanInput[];
  restorationTargets: RestorationTargetSpanInput[];
  manualNameTaken: boolean;
}

export async function loadComparisonSellRatesOnClient(
  queryable: Pick<PoolClient, 'query'>,
  siteId: string,
  dates: string[]
): Promise<ReadonlyMap<string, number | null>> {
  if (dates.length === 0) return new Map();
  const spans = await loadExistingSpans(queryable, siteId);
  const tariffs = await hydrateTariffs(queryable, [...new Set(spans.map(span => span.tariffId))]);
  const periods = spans.map(span => ({ ...span, periodId: span.id }));
  const sellRates = new Map([...tariffs].map(([id, tariff]) => [id, averageSell(tariff)]));
  return new Map(dates.map(date => [date, actualSellRateForDate(periods, sellRates, date)]));
}

export async function loadSiteSellFallbackOnClient(
  queryable: Pick<PoolClient, 'query'>,
  siteId: string,
  effectiveDate?: string
): Promise<SitePublicConversionContext> {
  const fallbackHash = tariffContentHash(buildDefaultTariff('Default Rate'));
  let chosenTariffId: number | null = null;

  if (effectiveDate) {
    const activeTesla = (await queryable.query<{ tariff_id: number }>(
      `SELECT p.tariff_id
       FROM "TariffEffectivePeriod" p
       JOIN "Tariff" t ON t.id = p.tariff_id
       WHERE p.site_id = $1 AND p.source = 'tesla' AND t.content_hash IS DISTINCT FROM $2
         AND p.effective_from <= $3::date AND (p.effective_to IS NULL OR p.effective_to >= $3::date)
       ORDER BY p.effective_from DESC, p.id DESC LIMIT 1`,
      [siteId, fallbackHash, effectiveDate]
    )).rows[0];
    if (activeTesla) {
      chosenTariffId = Number(activeTesla.tariff_id);
    } else {
      const origTesla = (await queryable.query<{ original_tariff_id: number }>(
        `SELECT o.original_tariff_id
         FROM "TariffSelectionOriginal" o
         JOIN "Tariff" t ON t.id = o.original_tariff_id
         WHERE o.site_id = $1 AND o.scope = 'actual' AND t.content_hash IS DISTINCT FROM $2
           AND o.effective_from <= $3::date AND (o.effective_to IS NULL OR o.effective_to >= $3::date)
         ORDER BY o.id DESC LIMIT 1`,
        [siteId, fallbackHash, effectiveDate]
      )).rows[0];
      if (origTesla) {
        chosenTariffId = Number(origTesla.original_tariff_id);
      }
    }
  }

  if (chosenTariffId === null) {
    const latestTesla = (await queryable.query<{ id: number }>(
      `SELECT id FROM "Tariff"
       WHERE site_id = $1 AND source = 'tesla' AND content_hash IS DISTINCT FROM $2
       ORDER BY updated DESC, id DESC LIMIT 1`,
      [siteId, fallbackHash]
    )).rows[0];
    if (latestTesla) {
      chosenTariffId = Number(latestTesla.id);
    }
  }

  if (chosenTariffId === null) {
    return { fallbackSellRate: 0, hasTeslaSellFallback: false };
  }

  const map = await hydrateTariffs(queryable, [chosenTariffId]);
  const tariff = map.get(chosenTariffId);
  if (!tariff) {
    return { fallbackSellRate: 0, hasTeslaSellFallback: false };
  }
  return {
    fallbackSellRate: roundRate(averageSell(tariff)),
    hasTeslaSellFallback: true,
  };
}

export async function loadReviewSpans(
  client: Pick<PoolClient, 'query'>, siteId: string, scope: TariffSelectionScope,
  viewerUserId: string | null, request: TariffSelectionRequest,
) {
  const existingSpans = await loadScopeSelectionSpans(client, siteId, scope, viewerUserId);
  const restorationTargets = request.candidate.kind === 'restore_tesla'
    ? await loadRestorationTargets(client, siteId, scope, request.candidate.originalSelectionId, request.effectiveFrom, request.effectiveTo)
    : [];
  return { existingSpans, restorationTargets };
}

export async function loadSelectionTimelineSnapshot(params: {
  siteId: string;
  scope: TariffSelectionScope;
  viewerUserId: string | null;
  request: TariffSelectionRequest;
  comparisonRevisionStarts?: string[];
}): Promise<SelectionTimelineSnapshot> {
  const { siteId, scope, viewerUserId, request, comparisonRevisionStarts } = params;
  const { existingSpans, restorationTargets } = await loadReviewSpans(pool, siteId, scope, viewerUserId, request);
  const fallback = request.candidate.kind === 'public' && !comparisonRevisionStarts
    ? await loadSiteSellFallbackOnClient(pool, siteId, request.effectiveFrom)
    : { fallbackSellRate: 0, hasTeslaSellFallback: false };
  const comparisonSellRates = comparisonRevisionStarts
    ? await loadComparisonSellRatesOnClient(pool, siteId, comparisonRevisionStarts)
    : undefined;

  let manualNameTaken = false;
  if (request.candidate.kind === 'manual' && scope === 'actual') {
    const parsed = compileSeasonsToParsedTariff(request.candidate.name, request.candidate.seasons);
    const newHash = tariffContentHash(parsed);
    const existingTariff = (await pool.query<{ id: number }>(
      `SELECT id FROM "Tariff"
       WHERE site_id = $1 AND source = 'manual' AND name = $2 AND content_hash = $3
       ORDER BY id DESC LIMIT 1`,
      [siteId, request.candidate.name, newHash]
    )).rows[0];
    const existing = await loadExistingSpans(pool, siteId, scope);
    manualNameTaken = await planNameTakenAfterReplacement(
      pool,
      existing,
      siteId,
      request.candidate.name,
      request.effectiveFrom,
      request.effectiveTo,
      existingTariff ? Number(existingTariff.id) : null
    );
  }

  return {
    fallbackSellRate: fallback.fallbackSellRate,
    hasTeslaSellFallback: fallback.hasTeslaSellFallback,
    comparisonSellRates,
    existingSpans,
    restorationTargets,
    manualNameTaken,
  };
}
