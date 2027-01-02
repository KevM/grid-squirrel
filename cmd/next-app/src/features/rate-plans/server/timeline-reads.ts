import { loadActiveActualPlanOnClient, type ActiveActualPlan } from './active-actual-plan';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import type { Tariff } from '@/lib/db-types';
import { loadSiteSellFallbackOnClient, loadTeslaFallbackTariff } from './tesla-rate-fallback';
import { loadHistoryWindow, type HistoryWindow } from '@/features/rate-plans/server/urdb/history-window';
import { type ExistingTimelineSpanInput } from './tariff-selection';
import { loadScopeSelectionSpans } from './selection-spans';
import type { SitePublicConversionContext } from './selection-candidates';

/** See loadActiveActualPlanOnClient. Reads from the pool unless a client is given. */
export async function loadActiveActualPlan(
  siteId: string,
  today: string,
  client?: Pick<PoolClient, 'query'>
): Promise<ActiveActualPlan | null> {
  return loadActiveActualPlanOnClient(client ?? pool, siteId, today);
}

export async function loadSitePublicConversionContext(
  siteId: string,
  effectiveDate?: string
): Promise<SitePublicConversionContext> {
  return loadSiteSellFallbackOnClient(pool, siteId, effectiveDate);
}

/** The fill window (null when nothing is left to fill) and the newest real Tesla version, for the history guide. */
export async function getRatePlanHistoryInputs(siteId: string, today: string): Promise<{ window: HistoryWindow | null; tesla: Tariff | null }> {
  const window = await loadHistoryWindow(pool, siteId, today);
  const tesla = await loadTeslaFallbackTariff(pool, siteId);
  return { window, tesla };
}

export async function loadAiHandoffSpans(
  siteId: string,
  viewerUserId: string | null
): Promise<{
  actualSpans: ExistingTimelineSpanInput[];
  referenceSpans: ExistingTimelineSpanInput[];
}> {
  const [actualSpans, referenceSpans] = await Promise.all([
    loadScopeSelectionSpans(pool, siteId, 'actual', viewerUserId),
    loadScopeSelectionSpans(pool, siteId, 'reference', viewerUserId),
  ]);
  return { actualSpans, referenceSpans };
}
