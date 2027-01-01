import { deriveRatePlanEligibility } from '../domain/rate-plan-eligibility';
import type { TariffAiHandoffCommitResponse, TariffAiHandoffPreviewResponse } from '../contracts/tariff-contract';
import { siteLocalDateString } from '@/lib/calendar-day';
import { TariffValidationError } from '../domain/tariff-timeline';
import { TariffNotFoundError, TariffTimelineRepo } from './tariff-timeline-repo';
import { buildBatchAiHandoffPreview } from './tariff-ai-preview';

export { TariffAiHandoffConflictError } from './tariff-ai-preview';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface TariffAiHandoffServiceDeps {
  now?: () => Date;
  repo?: Pick<
    TariffTimelineRepo,
    'getSiteUtilityContext' | 'loadAiHandoffSpans' | 'commitAiHandoffSelections'
  >;
}

export async function previewAiRatePlanHandoff(
  siteId: string,
  viewerUserId: string,
  rawBody: unknown,
  deps?: TariffAiHandoffServiceDeps
): Promise<TariffAiHandoffPreviewResponse> {
  if (!isPlainObject(rawBody) || typeof rawBody.rawInput !== 'string') {
    throw new TariffValidationError('rawInput is required.');
  }
  const repo = deps?.repo ?? new TariffTimelineRepo();
  const now = (deps?.now ?? (() => new Date()))();
  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');

  const timezone = site.timezone || 'UTC';
  const currency = (site.currency || 'USD').trim().toUpperCase();
  const todaySiteLocal = siteLocalDateString(now, timezone);
  const eligibility = site.eligibility ?? deriveRatePlanEligibility(site.rateCountry ?? null);

  const { actualSpans, referenceSpans } = await repo.loadAiHandoffSpans(siteId, viewerUserId);

  return buildBatchAiHandoffPreview({
    siteId,
    timezone,
    currency,
    todaySiteLocal,
    eligibility,
    rawInput: rawBody.rawInput,
    actualSpans,
    referenceSpans,
  });
}

export async function commitAiRatePlanHandoff(
  siteId: string,
  userId: string,
  rawBody: unknown,
  deps?: TariffAiHandoffServiceDeps
): Promise<TariffAiHandoffCommitResponse> {
  if (!isPlainObject(rawBody) || typeof rawBody.rawInput !== 'string') {
    throw new TariffValidationError('rawInput is required.');
  }
  if (typeof rawBody.expectedReviewHash !== 'string' || rawBody.expectedReviewHash.trim().length === 0) {
    throw new TariffValidationError('expectedReviewHash is required.');
  }
  if (typeof rawBody.verifiedAgainstBill !== 'boolean') {
    throw new TariffValidationError('verifiedAgainstBill must be a boolean.');
  }

  const repo = deps?.repo ?? new TariffTimelineRepo();
  const now = (deps?.now ?? (() => new Date()))();

  return repo.commitAiHandoffSelections(siteId, {
    userId,
    rawInput: rawBody.rawInput,
    expectedReviewHash: rawBody.expectedReviewHash.trim(),
    verifiedAgainstBill: rawBody.verifiedAgainstBill,
    now,
  });
}
