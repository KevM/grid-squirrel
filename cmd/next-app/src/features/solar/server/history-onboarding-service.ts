import { randomUUID } from 'node:crypto';
import { formatSiteDate } from '@/lib/date-utils';
import { onboardingWait } from '../domain/onboarding-retry';
import {
  executeClaimedStep, rateLimited, resolveStepDeps, type OnboardingServiceDeps, type OnboardingStepOutcome,
} from './claimed-onboarding-step';

export type { OnboardingServiceDeps, OnboardingStepOutcome } from './claimed-onboarding-step';
export { FILL_BUDGET } from './history-slice';

const DEFAULT_INTERACTIVE_LEASE_SECONDS = 45;
const DEFAULT_CRON_LEASE_SECONDS = 90;
const CRON_MAX_TIME_MS = 35_000;
const CRON_MAX_SITES = 3;

export interface OnboardSitesResult {
  checked: number;
  sites: Array<{
    siteId: string;
    outcome: OnboardingStepOutcome['outcome'];
  }>;
  stopped?: 'time-budget' | 'rate-limited';
}

export async function runOnboardingStepForSite(
  siteId: string,
  options: { leaseSeconds?: number; deps?: OnboardingServiceDeps } = {},
): Promise<OnboardingStepOutcome> {
  const deps = options.deps ?? {};
  const stepDeps = resolveStepDeps(deps);
  const { onboardingRepo, solarLayoutRepo, siteRepo, now } = stepDeps;
  const lockIdFactory = deps.lockIdFactory ?? randomUUID;
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_INTERACTIVE_LEASE_SECONDS;

  const site = await siteRepo.getSite(siteId);
  if (!site) {
    return { outcome: 'not_found', onboarding: null, layout: null };
  }
  if (!site.timezone) {
    return { outcome: 'unavailable', onboarding: null, layout: null };
  }

  const timeZone = site.timezone;
  const siteToday = formatSiteDate(now(), timeZone);
  const existing = await onboardingRepo.ensureActive(siteId, siteToday);
  const layout = await solarLayoutRepo.getBySiteId(siteId);

  if (existing.status === 'paused') {
    return {
      outcome: 'paused',
      reason: existing.pauseReason ?? 'reconnect_tesla',
      onboarding: existing,
      layout,
    };
  }
  if (existing.status === 'finished') {
    return {
      outcome: 'finished',
      reason: existing.finishReason ?? 'reached_one_year',
      onboarding: existing,
      layout,
    };
  }

  const connectionUserId = site.token_owner_id ?? site.user_id ?? '';
  const userRetryAfter = await onboardingRepo.getUserHistoryRetryAfter(connectionUserId);
  const currentNow = now();
  const { provider, waitingUntil } = onboardingWait(existing, userRetryAfter, currentNow);
  if (provider) return rateLimited(provider, currentNow, existing, layout);
  if (waitingUntil) {
    return {
      outcome: 'waiting',
      until: waitingUntil,
      reason: existing.waitReason ?? 'retrying',
      onboarding: existing,
      layout,
    };
  }

  const lockId = lockIdFactory();
  const claimed = await onboardingRepo.claimLease(siteId, lockId, leaseSeconds);
  if (!claimed) {
    const latest = await onboardingRepo.getBySiteId(siteId);
    return { outcome: 'leased', onboarding: latest ?? existing, layout };
  }

  return executeClaimedStep({
    site,
    claimed,
    layout,
    lockId,
    timeZone,
    connectionUserId,
    deps: stepDeps,
  });
}

export async function onboardSitesHistory(options: {
  maxTimeMs?: number;
  maxSites?: number;
  deps?: OnboardingServiceDeps;
} = {}): Promise<OnboardSitesResult> {
  const deps = options.deps ?? {};
  const maxTimeMs = options.maxTimeMs ?? CRON_MAX_TIME_MS;
  const maxSites = options.maxSites ?? CRON_MAX_SITES;
  const clock = deps.clock ?? Date.now;
  const stepDeps = resolveStepDeps(deps);
  const { onboardingRepo, solarLayoutRepo, siteRepo } = stepDeps;
  const lockId = (deps.lockIdFactory ?? randomUUID)();

  const startedAt = clock();
  const claimedRows = await onboardingRepo.claimNextDue(lockId, DEFAULT_CRON_LEASE_SECONDS, maxSites);
  const result: OnboardSitesResult = {
    checked: claimedRows.length,
    sites: [],
  };

  const rateLimitedUsers = new Set<string>();

  for (const row of claimedRows) {
    if (clock() - startedAt >= maxTimeMs) {
      result.stopped = 'time-budget';
      break;
    }
    if (rateLimitedUsers.has(row.connectionUserId)) {
      continue;
    }

    const site = await siteRepo.getSite(row.siteId);
    if (!site || !site.timezone) {
      result.sites.push({ siteId: row.siteId, outcome: 'unavailable' });
      continue;
    }
    const layout = await solarLayoutRepo.getBySiteId(row.siteId);
    const stepOutcome = await executeClaimedStep({
      site,
      claimed: row,
      layout,
      lockId,
      timeZone: site.timezone,
      connectionUserId: row.connectionUserId,
      deps: stepDeps,
    });
    result.sites.push({ siteId: row.siteId, outcome: stepOutcome.outcome });
    if (stepOutcome.outcome === 'rate_limited') {
      rateLimitedUsers.add(row.connectionUserId);
    }
  }

  return result;
}
