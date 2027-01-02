import { withTransaction } from '@/lib/pg-transaction';
import { loadActiveActualPlanOnClient, type ActiveActualPlan } from './active-actual-plan';
import { getSiteUtilityContext, getSiteRateCountry, getSiteUtility, type SiteUtilityContextResult } from './site-utility-reads';
import { commitSelection } from './selection-transaction';
import { applyHandoff, type HandoffInput } from './apply-handoff';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import type { Tariff, TariffSelectionScope } from '@/lib/db-types';
import { loadSiteSellFallbackOnClient, loadTeslaFallbackTariff } from './tesla-rate-fallback';
import { SYSTEM_COST_COMPONENTS, type SystemCostsInput } from '@/lib/system-costs';
import { SiteRepo } from '@/lib/site-repo';
import { loadHistoryWindow, type HistoryWindow } from '@/features/rate-plans/server/urdb/history-window';
import type { ExpandedRevision } from '@/features/rate-plans/server/urdb/history-expand';
import { type ExistingTimelineSpanInput } from './tariff-selection';
import type { SiteRateCountryDTO, SiteTariffsTimelineResponse, TariffSelectionRequest } from '@/features/rate-plans/contracts/tariff-contract';
import { PublicPlansIneligibleError, UtilityChangedError } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { type TariffPlanWriteInput } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError } from './tariff-not-found';
import { loadScopeSelectionSpans } from './selection-spans';
import { applyTariffSelectionOnClient, type ApplyTariffSelectionResult, type ApplyTariffSelectionInput } from './apply-selection';
import { type FixedComparisonWrite } from './fixed-comparisons';

import { createManualPeriod, updatePeriod, deleteManualPeriod } from './actual-period-edits';
import { createReferencePeriod, updateReferencePeriod, deleteReferencePeriod } from './reference-period-edits';

import { loadTimeline } from './load-timeline';
import { loadSelectionAuditHistory, type SelectionAuditRecord } from './selection-audit';

import { commitReviewedSelection } from './commit-reviewed-selection';
import type { CommitReviewedSelectionInput, SitePublicConversionContext } from './selection-candidates';
import { loadSelectionTimelineSnapshot, type SelectionTimelineSnapshot } from './selection-snapshot';

import { writeRateCountry } from './write-rate-country';
import { writeSiteUtility, writePlanLabel } from './write-site-utility';
import { writeRateHistory } from './write-rate-history';

export { TariffSelectionConflictError } from './commit-reviewed-selection';
export { resolvePublicSelectionPlans, type CommitReviewedSelectionInput, type PreparedPublicSelection, type ResolvedPublicCandidatePlan, type SitePublicConversionContext } from './selection-candidates';
export { loadSiteSellFallbackOnClient };
export { type SelectionTimelineSnapshot } from './selection-snapshot';
export type { SelectionAuditRecord } from './selection-audit';
export { PublicPlansIneligibleError, UtilityChangedError };

export { TariffNotFoundError };

export { loadActiveActualPlanOnClient, type ActiveActualPlan };
export type { SiteUtilityContextResult };

export class TariffTimelineRepo {
  /** See loadActiveActualPlanOnClient. Reads from the pool unless a client is given. */
  async loadActiveActualPlan(
    siteId: string,
    today: string,
    client?: Pick<PoolClient, 'query'>
  ): Promise<ActiveActualPlan | null> {
    return loadActiveActualPlanOnClient(client ?? pool, siteId, today);
  }

  async getSiteUtilityContext(siteId: string): Promise<SiteUtilityContextResult | null> {
    return getSiteUtilityContext(siteId);
  }

  async getSiteRateCountry(siteId: string): Promise<SiteRateCountryDTO> {
    return getSiteRateCountry(siteId);
  }

  async setSiteRateCountry(
    siteId: string,
    userId: string,
    rawInput: unknown
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    reattributionRange: { fromDate: string; toDate: string | null } | null;
  }> {
    const reattributionRange = await writeRateCountry(siteId, userId, rawInput);
    return { timeline: await this.getTimeline(siteId, userId), reattributionRange };
  }

  async loadSitePublicConversionContext(
    siteId: string,
    effectiveDate?: string
  ): Promise<SitePublicConversionContext> {
    return loadSiteSellFallbackOnClient(pool, siteId, effectiveDate);
  }

  async loadSelectionTimelineSnapshot(params: {
    siteId: string;
    scope: TariffSelectionScope;
    viewerUserId: string | null;
    request: TariffSelectionRequest;
    comparisonRevisionStarts?: string[];
  }): Promise<SelectionTimelineSnapshot> {
    return loadSelectionTimelineSnapshot(params);
  }

  /** The fill window (null when nothing is left to fill) and the newest real Tesla version, for the history guide. */
  async getRatePlanHistoryInputs(siteId: string, today: string): Promise<{ window: HistoryWindow | null; tesla: Tariff | null }> {
    const window = await loadHistoryWindow(pool, siteId, today);
    const tesla = await loadTeslaFallbackTariff(pool, siteId);
    return { window, tesla };
  }

  async getSiteUtility(siteId: string): Promise<string | null> {
    return getSiteUtility(siteId);
  }

  async setSiteUtility(siteId: string, userId: string, input: { name: string } | { skipped: true }): Promise<SiteTariffsTimelineResponse> {
    await writeSiteUtility(siteId, userId, input);
    return this.getTimeline(siteId, userId);
  }

  async setSitePlanLabel(siteId: string, userId: string, label: string, expectedUtility: string): Promise<SiteTariffsTimelineResponse> {
    await writePlanLabel(siteId, userId, label, expectedUtility);
    return this.getTimeline(siteId, userId);
  }

  /**
   * Saves the owner's answers from the rate plan history guide in one transaction: each public
   * rate revision becomes an owner (`manual`) plan, clipped to the fill window minus the owner's
   * own plans, and `openLabel` (only without Tesla versions) becomes the site's plan pick.
   */
  async saveRatePlanHistory(siteId: string, userId: string, expectedUtility: string, revisions: ExpandedRevision[], openLabel: string | null, fixed: FixedComparisonWrite[] = []): Promise<SiteTariffsTimelineResponse> {
    await writeRateHistory(siteId, userId, expectedUtility, revisions, openLabel, fixed);
    return this.getTimeline(siteId, userId);
  }

  /** Replaces both components: a `null` component deletes its row. Costs are not re-attributed. */
  async saveSystemCosts(siteId: string, userId: string, input: SystemCostsInput): Promise<SiteTariffsTimelineResponse> {
    await withTransaction(pool, async client => {
      const site = await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
      if (!site.rowCount) throw new TariffNotFoundError('Site not found');
      for (const component of SYSTEM_COST_COMPONENTS) {
        const cost = input[component];
        if (!cost) {
          await client.query('DELETE FROM "SiteSystemCost" WHERE site_id = $1 AND component = $2', [siteId, component]);
          continue;
        }
        await client.query(
          `INSERT INTO "SiteSystemCost" (site_id, component, install_date, price, tax_credit_percent, incentives, updated_by_user_id, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, now())
           ON CONFLICT (site_id, component) DO UPDATE SET install_date = EXCLUDED.install_date, price = EXCLUDED.price,
             tax_credit_percent = EXCLUDED.tax_credit_percent, incentives = EXCLUDED.incentives,
             updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = now()`,
          [siteId, component, cost.installDate, cost.price, cost.taxCreditPercent, cost.incentives, userId]
        );
      }
    });
    new SiteRepo().invalidateCache(siteId);
    return this.getTimeline(siteId, userId);
  }

  async getTimeline(siteId: string, viewerUserId: string | null): Promise<SiteTariffsTimelineResponse> {
    return loadTimeline(siteId, viewerUserId);
  }

  async createManualPeriod(
    siteId: string,
    userId: string,
    input: TariffPlanWriteInput
  ): Promise<SiteTariffsTimelineResponse> {
    await createManualPeriod(siteId, userId, input);
    return this.getTimeline(siteId, userId);
  }

  async updatePeriod(
    siteId: string,
    periodId: number,
    userId: string,
    patch: Partial<TariffPlanWriteInput>
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    affectedRange: { fromDate: string; toDate: string | null };
  }> {
    const affectedRange = await updatePeriod(siteId, periodId, userId, patch);
    return { timeline: await this.getTimeline(siteId, userId), affectedRange };
  }

  async deleteManualPeriod(
    siteId: string,
    periodId: number,
    userId: string
  ): Promise<{
    timeline: SiteTariffsTimelineResponse;
    removedRange: { fromDate: string; toDate: string | null };
  }> {
    const removedRange = await deleteManualPeriod(siteId, periodId, userId);
    return { timeline: await this.getTimeline(siteId, userId), removedRange };
  }

  async createReferencePeriod(
    siteId: string,
    userId: string,
    input: TariffPlanWriteInput
  ): Promise<SiteTariffsTimelineResponse> {
    await createReferencePeriod(siteId, userId, input);
    return this.getTimeline(siteId, userId);
  }

  async updateReferencePeriod(
    siteId: string,
    userId: string,
    periodId: number,
    patch: Partial<TariffPlanWriteInput>
  ): Promise<SiteTariffsTimelineResponse> {
    await updateReferencePeriod(siteId, userId, periodId, patch);
    return this.getTimeline(siteId, userId);
  }

  async deleteReferencePeriod(
    siteId: string,
    periodId: number,
    viewerUserId: string | null = null
  ): Promise<SiteTariffsTimelineResponse> {
    await deleteReferencePeriod(siteId, periodId, viewerUserId);
    return this.getTimeline(siteId, viewerUserId);
  }

  async applySelection(
    siteId: string,
    input: ApplyTariffSelectionInput
  ): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
    const result = await commitSelection(siteId, input.userId, input.scope, (client, site) => {
      const today = siteLocalDateString(new Date(), site.timezone || 'UTC');
      return applyTariffSelectionOnClient(client, siteId, today, input);
    });
    return {
      ...result,
      timeline: await this.getTimeline(siteId, input.userId),
    };
  }

  async commitReviewedSelection(
    siteId: string,
    input: CommitReviewedSelectionInput
  ): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
    const result = await commitReviewedSelection(siteId, input);
    const { userId } = input;
    return {
      ...result,
      timeline: await this.getTimeline(siteId, userId),
    };
  }

  async getSelectionAuditHistory(
    siteId: string,
    scope: TariffSelectionScope,
    viewerUserId: string | null
  ): Promise<SelectionAuditRecord[]> {
    return loadSelectionAuditHistory(siteId, scope, viewerUserId);
  }

  async loadAiHandoffSpans(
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

  async commitAiHandoffSelections(
    siteId: string,
    input: HandoffInput
  ): Promise<import('@/features/rate-plans/contracts/tariff-contract').TariffAiHandoffCommitResponse> {
    const result = await applyHandoff(siteId, input);
    return { ...result, timeline: await this.getTimeline(siteId, input.userId) };
  }
}
