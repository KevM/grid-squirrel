import { readTeslaPlan } from './tesla-tou-sync';
import { createHash } from 'crypto';
import { canonicalizeValue } from './review-hash';
import { siteLocalDateString } from '@/lib/calendar-day';
import type * as timelineOps from './timeline-operations';
import { type ActiveActualPlan, TariffNotFoundError, type SiteUtilityContextResult } from './timeline-operations';
import { isTeslaConnectionRequired } from '@/lib/tesla-refresh-outcome';
import { isTeslaAuthError, TeslaAuthError } from '@/lib/tesla-fleet-errors';
import type { EnergySiteInfo, TariffV2 } from '@/lib/tesla-fleet-contract';
import type { TeslaClient } from '@/lib/tesla-client';
import {
  buildTeslaTariff,
  teslaPlansMatch,
  validateForTesla,
} from '../domain/tesla-plan';
import type { TeslaSyncProblem } from '../contracts/tariff-contract';
import { TeslaSyncUnavailableError, teslaRejection } from './tesla-sync-errors';

interface PlanReads {
  repo: Pick<typeof timelineOps, 'getSiteUtilityContext' | 'loadActiveActualPlan'>;
  now: () => Date;
}

/**
 * Digest over everything the write depends on: the active selection, PWUsage's seasons, Tesla's
 * content as read and the payload that would be written. A commit whose fingerprint differs from
 * the preview's is a conflict.
 */
export function syncFingerprint(siteId: string, plan: ActiveActualPlan, content: TariffV2): { fingerprint: string; payload: TariffV2 } {
  const payload = buildTeslaTariff(content, { name: plan.name, seasons: plan.seasons });
  const canonical = canonicalizeValue({
    version: 1,
    siteId,
    selectionId: plan.selectionId,
    proposedSeasons: plan.seasons,
    freshTeslaContent: content,
    payload,
  });
  return { fingerprint: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'), payload };
}

export interface PreparedSync {
  site: SiteUtilityContextResult;
  plan: ActiveActualPlan;
  content: TariffV2;
  current: ReturnType<typeof readTeslaPlan>;
  payload: TariffV2;
  fingerprint: string;
  currency: string;
}

/**
 * A Tesla read that failed for a reason other than auth or a 4xx rejection (server error, network,
 * rate limit) means Tesla is unavailable. Nothing was written, so that is reported as such, not thrown.
 */
async function readTeslaSite(client: TeslaClient, siteId: string): Promise<EnergySiteInfo> {
  try {
    return await client.getEnergySiteInfo(siteId);
  } catch (error) {
    if (error instanceof TeslaAuthError || isTeslaAuthError(error) || isTeslaConnectionRequired(error) || teslaRejection(error) !== null) {
      throw error;
    }
    console.error(`[TeslaSync] Tesla read for site ${siteId} failed`, error);
    throw new TeslaSyncUnavailableError('tesla_unavailable');
  }
}

/** True when Tesla's `content` is the plan PWUsage holds. A day-specific plan on either side never matches. */
export function planMatchesTesla(plan: ActiveActualPlan, content: PreparedSync['current'], currency: string): boolean {
  return teslaPlansMatch(plan.seasons, content.seasons, {
    pwusageCurrency: currency,
    teslaCurrency: content.currency,
    eitherDaySpecific: plan.daySpecific || content.daySpecific,
  });
}

const DAY_SPECIFIC_MESSAGE = "This plan has rules for specific weekdays. Tesla's plan can only hold one schedule for weekdays and one for weekends, so it can't be sent as is.";

/** Everything that stops this plan being sent: Tesla's limits, plus day-specific rules it cannot hold. */
export function syncProblems(plan: ActiveActualPlan, currency: string): TeslaSyncProblem[] {
  const problems = validateForTesla(plan.seasons, currency);
  if (plan.daySpecific) problems.push({ code: 'day_specific_schedule', message: DAY_SPECIFIC_MESSAGE });
  return problems;
}

/** Reads the site's active plan and Tesla's current content (no lock, no write). */
export async function prepare(siteId: string, client: TeslaClient, d: PlanReads): Promise<PreparedSync> {
  const site = await d.repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');
  const today = siteLocalDateString(d.now(), site.timezone || 'UTC');
  const plan = await d.repo.loadActiveActualPlan(siteId, today);
  if (!plan) throw new TeslaSyncUnavailableError('no_active_plan');

  const info = await readTeslaSite(client, siteId);
  if (!info.components?.tou_capable) throw new TeslaSyncUnavailableError('not_tou_capable');
  if (!info.tariff_content_v2) throw new TeslaSyncUnavailableError('no_tesla_plan');

  const content = info.tariff_content_v2;
  const { fingerprint, payload } = syncFingerprint(siteId, plan, content);
  return {
    site,
    plan,
    content,
    current: readTeslaPlan(content),
    payload,
    fingerprint,
    currency: (site.currency || 'USD').trim().toUpperCase(),
  };
}

/** Prepares a preview, turning Tesla's own failures into the unavailable reason the owner can act on. */
export async function prepareForPreview(siteId: string, client: TeslaClient, d: PlanReads): Promise<PreparedSync> {
  try {
    return await prepare(siteId, client, d);
  } catch (error) {
    if (error instanceof TeslaSyncUnavailableError) throw error;
    if (error instanceof TeslaAuthError && error.status === 403) throw new TeslaSyncUnavailableError('not_allowed');
    if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) throw new TeslaSyncUnavailableError('needs_reauth');
    if (teslaRejection(error) !== null) {
      console.error(`[TeslaSync] Tesla refused the read for site ${siteId}`, error);
      throw new TeslaSyncUnavailableError('tesla_unavailable');
    }
    throw error;
  }
}
