import type { PeriodQueryRow } from './period-row';
import { estimateFreshness } from '@/features/rate-plans/domain/urdb/match';
import { pool } from '@/lib/db';
import type { RateCountrySource, SiteTariffReattributionRow } from '@/lib/db-types';
import { type SystemCostRow } from '@/lib/system-costs';
import { loadHistoryWindow } from '@/features/rate-plans/server/urdb/history-window';
import type { SiteTariffsTimelineResponse } from '@/features/rate-plans/contracts/tariff-contract';
import { TeslaTariffSyncRepo } from './tesla-tariff-sync-repo';
import { deriveRatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { buildSiteTariffsTimelineResponse, parseSiteBattery, type LatestTeslaTariffSummary } from './timeline-response';
import { hydrateTariffs } from './tariff-graph';
import { TariffNotFoundError } from './tariff-not-found';
import { loadScopePeriodRows } from './selection-spans';

function freshnessPeriod(row: PeriodQueryRow) {
  const { tariff_id, source, effective_from, effective_to } = row;
  return { tariff_id: Number(tariff_id), source, effective_from, effective_to };
}

export async function loadTimeline(siteId: string, viewerUserId: string | null): Promise<SiteTariffsTimelineResponse> {
  const [
    siteRes,
    actualPeriodRows,
    referencePeriodRows,
    latestTeslaRes,
    lastSync,
    systemCostRes,
    reattrRes,
    utilityRes,
    estimateSourceRes,
  ] = await Promise.all([
    pool.query<{
      id: string;
      timezone: string;
      installed: Date | string;
      currency: string | null;
      rate_country?: string | null;
      rate_country_source?: RateCountrySource | null;
      rate_country_updated_at?: Date | string | null;
      nameplate_energy: string | number | null;
      nameplate_power: string | number | null;
      backup_reserve_percent: string | number | null;
      tou_capable: boolean | null;
      has_tesla_content: boolean;
    }>(
      `SELECT id, timezone, installed,
              COALESCE(json -> 'tariff_content_v2' ->> 'currency', json ->> 'currency', 'USD') AS currency,
              rate_country,
              rate_country_source,
              rate_country_updated_at,
              json ->> 'nameplate_energy' AS nameplate_energy,
              json ->> 'nameplate_power' AS nameplate_power,
              json ->> 'backup_reserve_percent' AS backup_reserve_percent,
              (json -> 'components' ->> 'tou_capable') = 'true' AS tou_capable,
              json ->> 'tariff_content_v2' IS NOT NULL AS has_tesla_content
       FROM "Site" WHERE id = $1`,
      [siteId]
    ),
    loadScopePeriodRows(pool, siteId, 'actual'),
    loadScopePeriodRows(pool, siteId, 'reference'),
    pool.query<LatestTeslaTariffSummary & { newer_urdb_name: string | null; newer_urdb_start: string | null }>(
      `SELECT t.id, t.name, t.updated, t.content_hash,
              anchor.newer_urdb_name, anchor.newer_urdb_start::text
       FROM "Tariff" t
       LEFT JOIN "TariffUrdbSource" anchor
         ON anchor.tariff_id = t.id AND anchor.site_id = t.site_id
        AND anchor.role = 'tesla_anchor' AND anchor.newer_urdb_label IS NOT NULL
       WHERE t.site_id = $1 AND t.source = 'tesla'
       ORDER BY t.id DESC LIMIT 1`,
      [siteId]
    ),
    new TeslaTariffSyncRepo(pool).latestForSite(siteId),
    pool.query<SystemCostRow>(
      `SELECT component, install_date::text, price::text, tax_credit_percent::text, incentives::text
       FROM "SiteSystemCost" WHERE site_id = $1`,
      [siteId]
    ),
    pool.query<SiteTariffReattributionRow>(
      'SELECT * FROM "SiteTariffReattribution" WHERE site_id = $1',
      [siteId]
    ),
    pool.query<{ status: string; choice: string; urdb_utility: string | null }>(
      `SELECT status, choice, urdb_utility FROM "SiteUtility" WHERE site_id = $1`, [siteId]
    ),
    pool.query<{ tariff_id: number; role: string; start_date: string; revision_start: string | null }>(
      `SELECT tariff_id, role, start_date::text, revision_start::text FROM "TariffUrdbSource" WHERE site_id = $1 AND role IN ('estimated_actual', 'estimated_reference')`,
      [siteId]
    ),
  ]);
  const siteRow = siteRes.rows[0];
  if (!siteRow) throw new TariffNotFoundError('Site not found');
  const timezone = siteRow.timezone || 'UTC';
  const currency = siteRow.currency || 'USD';
  const today = siteLocalDateString(new Date(), timezone);
  const siteInstalled = siteLocalDateString(new Date(siteRow.installed), timezone);
  const battery = parseSiteBattery(siteRow);

  const latestTesla = latestTeslaRes.rows[0];
  const utility = utilityRes.rows[0];
  const tariffIds = [...new Set([
    ...actualPeriodRows.map(r => Number(r.tariff_id)),
    ...referencePeriodRows.map(r => Number(r.tariff_id)),
    ...(latestTesla ? [Number(latestTesla.id)] : []),
  ])];
  const tariffMap = await hydrateTariffs(pool, tariffIds);

  const timeline = buildSiteTariffsTimelineResponse({
    siteId,
    timezone,
    currency,
    today,
    viewerUserId,
    periodRows: actualPeriodRows,
    referencePeriodRows,
    tariffMap,
    siteInstalled,
    battery,
    systemCostRows: systemCostRes.rows,
    reattribution: reattrRes.rows[0],
    latestTesla,
    touCapable: siteRow.tou_capable === true,
    hasTeslaContent: siteRow.has_tesla_content === true,
    lastSync,
    rateCountry: siteRow.rate_country ?? null,
    rateCountrySource: siteRow.rate_country_source ?? null,
    rateCountryUpdatedAt: siteRow.rate_country_updated_at ?? null,
  });
  if (utility) {
    const skipped = utility.choice === 'skipped';
    const eligibility = timeline.rateCountry?.eligibility ?? deriveRatePlanEligibility(siteRow.rate_country ?? null);
    const hasIneligiblePublicSelection = timeline.rateCountry?.hasIneligiblePublicSelection ?? false;
    const freshness = skipped ? { newestRevisionStart: null, mayBeOutdated: false } : estimateFreshness({
      today,
      periodRows: actualPeriodRows.map(freshnessPeriod),
      referencePeriodRows: referencePeriodRows.map(freshnessPeriod),
      sources: estimateSourceRes.rows.map(row => ({ tariff_id: Number(row.tariff_id), role: row.role, start_date: row.start_date, revision_start: row.revision_start })),
    });
    if (eligibility === 'us') {
      timeline.estimates = {
        status: skipped ? 'skipped' : utility.status === 'running' ? 'pending' : utility.status as Exclude<import('@/features/rate-plans/contracts/tariff-contract').EstimatesStatusDTO['status'], 'skipped'>,
        utilityName: utility.urdb_utility,
        teslaPlanOutOfDate: !skipped && latestTesla?.newer_urdb_name != null,
        newerPlanName: skipped ? null : latestTesla?.newer_urdb_name ?? null,
        newerPlanStart: skipped ? null : latestTesla?.newer_urdb_start ?? null,
        ...freshness,
        historyGuide: null,
        eligibility,
        needsCountryConfirmation: false,
        hasIneligiblePublicSelection: false,
      };
      if (!skipped && utility.urdb_utility !== null && (utility.status === 'ready' || utility.status === 'needs_plan')) {
        const window = await loadHistoryWindow(pool, siteId, today);
        if (window) timeline.estimates.historyGuide = { historyStart: window.historyStart, fillThrough: window.fillThrough, unconfirmedDays: window.unconfirmedDays };
      }
    } else {
      // Existing unresolved ('unknown') and 'outside_us' sites must not be routed to a US utility search.
      timeline.estimates = {
        status: skipped ? 'skipped' : 'ready',
        utilityName: null,
        teslaPlanOutOfDate: false,
        newerPlanName: null,
        newerPlanStart: null,
        ...freshness,
        historyGuide: null,
        eligibility,
        needsCountryConfirmation: eligibility === 'unknown',
        hasIneligiblePublicSelection,
      };
    }
  }
  return timeline;
}
