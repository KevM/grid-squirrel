import { readTeslaPlan } from './tesla-tou-sync';
import type { TeslaSyncPreview, TeslaSyncResult } from '@/features/rate-plans/contracts/tariff-contract';
import { isPaused } from '@/lib/emergency-controls';
import type { PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import { Importer } from '@/lib/importer';
import type { SiteTariffsTimelineResponse } from '@/features/rate-plans/contracts/tariff-contract';
import { siteLocalDateString } from '@/lib/calendar-day';
import * as timelineOps from './timeline-operations';
import { TariffNotFoundError } from './timeline-operations';
import { TeslaTariffSyncRepo, type TeslaSyncFinalStatus } from './tesla-tariff-sync-repo';
import { createMemberCommandClient } from '@/lib/tesla-client-factory';
import { ioDelay, withIoDeadline } from '@/lib/io-deadline';
import type { EnergySiteInfo } from '@/lib/tesla-fleet-contract';
import type { TeslaClient } from '@/lib/tesla-client';
import { applyTeslaAdjustments } from '../domain/tesla-plan';
import { classifyTeslaError, storedStatus, TeslaSyncUnavailableError, UNAVAILABLE_COPY } from './tesla-sync-errors';
import { planMatchesTesla, prepare, prepareForPreview, syncFingerprint, syncProblems, type PreparedSync } from './prepare-tesla-sync';

export { TeslaSyncUnavailableError, type TeslaSyncUnavailableReason } from './tesla-sync-errors';

/** Read-back: up to five reads, four seconds apart, and never past 20 s after the write started. */
const READ_BACK_ATTEMPTS = 5;
const READ_BACK_INTERVAL_MS = 4000;
const READ_BACK_BUDGET_MS = 20_000;
/** The commit route allows 50 s. The follow-up import only runs when this much of the budget is left. */
const COMMIT_BUDGET_MS = 45_000;
const IMPORT_MIN_REMAINING_MS = 10_000;
/** Recording an attempt's outcome gets its own short deadline, so it still runs after the request's deadline aborts. */
const RECORD_ATTEMPT_DEADLINE_MS = 5_000;

const CONFIRMED_COPY = 'Tesla now has this plan.';
const UNCONFIRMED_COPY = "Sent to Tesla. It hasn't confirmed yet; Grid Squirrel will check again.";
const CONFLICT_COPY = 'Tesla or your rate plan changed since you reviewed it. Review the plan again before syncing.';
const IN_FLIGHT_COPY = 'A sync to Tesla is already in progress for this site.';
const REJECTED_FALLBACK_COPY = 'Tesla did not accept this plan.';

/** The connection that holds the Site row lock. */
type SyncConnection = Pick<PoolClient, 'query' | 'release'>;

export interface TeslaTariffSyncDeps {
  clientFor?: (siteId: string, userId: string) => Promise<TeslaClient | null>;
  repo?: Pick<typeof timelineOps, 'getSiteUtilityContext' | 'getTimeline' | 'loadActiveActualPlan'>;
  syncRepo?: Pick<TeslaTariffSyncRepo, 'beginAttempt' | 'finishAttempt'>;
  connect?: () => Promise<SyncConnection>;
  importSite?: (client: TeslaClient, siteId: string) => Promise<void>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

type ResolvedDeps = Required<TeslaTariffSyncDeps>;

function resolveDeps(deps: TeslaTariffSyncDeps = {}): ResolvedDeps {
  return {
    // A rate limit surfaces as an error (a failed sync before the write) instead of waiting out Tesla's retry-after.
    clientFor: deps.clientFor ?? ((siteId, userId) => createMemberCommandClient(siteId, userId, { rateLimit: 'surface' })),
    repo: deps.repo ?? timelineOps,
    syncRepo: deps.syncRepo ?? new TeslaTariffSyncRepo(),
    connect: deps.connect ?? (() => defaultPool.connect()),
    importSite: deps.importSite ?? (async (client, siteId) => {
      await new Importer(client).ensureSite(siteId);
    }),
    now: deps.now ?? (() => new Date()),
    sleep: deps.sleep ?? ioDelay,
  };
}

/** What the owner sees before pressing Sync to Tesla. Read-only. */
export async function previewTeslaSync(
  siteId: string,
  userId: string,
  deps?: TeslaTariffSyncDeps
): Promise<TeslaSyncPreview> {
  const d = resolveDeps(deps);
  const client = await d.clientFor(siteId, userId);
  if (!client) throw new TeslaSyncUnavailableError('needs_reauth');

  const prep = await prepareForPreview(siteId, client, d);
  if (planMatchesTesla(prep.plan, prep.current, prep.currency)) {
    throw new TeslaSyncUnavailableError('no_difference');
  }

  return {
    fingerprint: prep.fingerprint,
    current: { name: prep.content.name, seasons: prep.current.seasons },
    proposed: {
      name: prep.plan.name,
      seasons: prep.plan.seasons,
      source: prep.plan.source,
      selectionId: prep.plan.selectionId,
    },
    adjustments: applyTeslaAdjustments(prep.plan.seasons).adjustments,
    problems: syncProblems(prep.plan, prep.currency),
    estimated: prep.plan.source === 'estimated',
  };
}

/** Records the attempt's outcome. A failure here is logged, never thrown, so the outcome still reaches the caller. */
async function recordAttempt(
  d: ResolvedDeps,
  attemptId: number,
  status: TeslaSyncFinalStatus,
  teslaResponse?: unknown
): Promise<void> {
  try {
    // parent = null: detach from the request's abort signal, which may already have fired.
    await withIoDeadline(RECORD_ATTEMPT_DEADLINE_MS, () => d.syncRepo.finishAttempt(attemptId, status, teslaResponse), null);
  } catch (error) {
    console.error(`[TeslaSync] Could not record attempt ${attemptId} as ${status}`, error);
  }
}

/** The timeline is optional in the result: a failed fetch after a write is logged and dropped. */
async function timelineAfterSync(d: ResolvedDeps, siteId: string, userId: string): Promise<SiteTariffsTimelineResponse | undefined> {
  try {
    return await d.repo.getTimeline(siteId, userId);
  } catch (error) {
    console.error(`[TeslaSync] Could not load the timeline for site ${siteId} after syncing`, error);
    return undefined;
  }
}

type LockOutcome = { attemptId: number } | { stop: TeslaSyncResult };

/**
 * Under the Site row lock: re-reads today's plan, confirms the fingerprint still matches, and
 * records the attempt. No network call happens here; the transaction commits before the write.
 */
async function beginAttemptUnderLock(
  siteId: string,
  userId: string,
  prep: PreparedSync,
  d: ResolvedDeps
): Promise<LockOutcome> {
  const tx = await d.connect();
  try {
    await tx.query('BEGIN');
    const site = await tx.query<{ timezone: string }>('SELECT timezone FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
    const timezone = site.rows[0]?.timezone;
    if (!timezone) throw new TariffNotFoundError('Site not found');

    const locked = await d.repo.loadActiveActualPlan(siteId, siteLocalDateString(d.now(), timezone), tx);
    const lockedFingerprint = locked ? syncFingerprint(siteId, locked, prep.content).fingerprint : null;
    if (!locked || lockedFingerprint !== prep.fingerprint) {
      await tx.query('ROLLBACK');
      return { stop: { outcome: 'conflict', message: CONFLICT_COPY } };
    }

    const latestTesla = await tx.query<{ id: number }>(
      `SELECT id FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' ORDER BY id DESC LIMIT 1`,
      [siteId]
    );
    const begun = await d.syncRepo.beginAttempt(tx, {
      siteId,
      userId,
      fingerprint: prep.fingerprint,
      selectionId: locked.selectionId,
      replacedTeslaTariffId: latestTesla.rows[0] ? Number(latestTesla.rows[0].id) : null,
      sentContent: prep.payload,
    });
    await tx.query('COMMIT');
    if ('inFlight' in begun) return { stop: { outcome: 'in_flight', message: IN_FLIGHT_COPY } };
    return { attemptId: begun.id };
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    tx.release();
  }
}

/**
 * Reads Tesla up to five times after the write, stopping once `deadlineMs` (epoch ms) has passed.
 * A failed read counts as not matching.
 */
async function readBackMatches(
  client: TeslaClient,
  siteId: string,
  prep: PreparedSync,
  d: ResolvedDeps,
  deadlineMs: number
): Promise<boolean> {
  for (let read = 0; read < READ_BACK_ATTEMPTS; read++) {
    const remaining = deadlineMs - d.now().getTime();
    if (remaining <= 0) break;
    await d.sleep(Math.min(READ_BACK_INTERVAL_MS, remaining));
    try {
      const info: EnergySiteInfo = await client.getEnergySiteInfo(siteId);
      const content = info.tariff_content_v2;
      if (content && planMatchesTesla(prep.plan, readTeslaPlan(content), prep.currency)) {
        return true;
      }
    } catch {
      // Not matching yet: the next read may succeed.
    }
  }
  return false;
}

/**
 * Sends today's plan to Tesla. Only this function writes. A stale fingerprint, a second press
 * while an attempt is sending, and a plan with problems all stop before any write.
 */
export async function commitTeslaSync(
  siteId: string,
  userId: string,
  fingerprint: string,
  deps?: TeslaTariffSyncDeps
): Promise<TeslaSyncResult> {
  const d = resolveDeps(deps);
  const paused = { outcome: 'unavailable', message: 'Sync to Tesla is paused. Your saved rate plan is still available.' } as const;
  if (await isPaused('tariff_paused')) return paused;
  const startedAtMs = d.now().getTime();
  const client = await d.clientFor(siteId, userId);
  if (!client) return { outcome: 'needs_reauth', message: UNAVAILABLE_COPY.needs_reauth };

  let prep: PreparedSync;
  try {
    prep = await prepare(siteId, client, d);
  } catch (error) {
    if (error instanceof TeslaSyncUnavailableError) {
      if (error.reason === 'needs_reauth') return { outcome: 'needs_reauth', message: error.message };
      if (error.reason === 'tesla_unavailable') return { outcome: 'failed', message: error.message };
      return { outcome: 'unavailable', message: error.message };
    }
    // Only Tesla's own errors become outcomes; anything else (database, programming) is a 500.
    const failure = classifyTeslaError(error);
    if (!failure) throw error;
    return failure;
  }

  if (prep.fingerprint !== fingerprint) return { outcome: 'conflict', message: CONFLICT_COPY };

  const problems = syncProblems(prep.plan, prep.currency);
  if (problems.length > 0) {
    return { outcome: 'unavailable', message: problems.map(problem => problem.message).join(' ') };
  }

  const locked = await beginAttemptUnderLock(siteId, userId, prep, d);
  if ('stop' in locked) return locked.stop;
  const { attemptId } = locked;

  if (await isPaused('tariff_paused')) {
    await recordAttempt(d, attemptId, 'not_allowed', { error: paused.message });
    return paused;
  }
  const writeStartedAtMs = d.now().getTime();
  let written: Awaited<ReturnType<TeslaClient['setTimeOfUseSettings']>> | undefined;
  try {
    written = await client.setTimeOfUseSettings(siteId, prep.payload);
  } catch (error) {
    const failure = classifyTeslaError(error);
    if (failure) {
      // Tesla answered with a definite refusal: nothing was stored.
      await recordAttempt(d, attemptId, storedStatus(failure.outcome), { error: failure.message ?? REJECTED_FALLBACK_COPY });
      return failure;
    }
    // Ambiguous: a timeout or dropped connection can come after Tesla stored the plan. Read back to find out.
    console.error(`[TeslaSync] Write for site ${siteId} failed without a Tesla answer; checking Tesla`, error);
  }

  // The write may have landed. If the request is aborted from here on, record unconfirmed before rethrowing
  // so the attempt does not stay 'sending' until the reaper marks it failed.
  let recorded = false;
  try {
    const matches = await readBackMatches(client, siteId, prep, d, writeStartedAtMs + READ_BACK_BUDGET_MS);
    if (matches) {
      recorded = true;
      await recordAttempt(d, attemptId, 'confirmed', written);
      // The import is best effort: with the budget nearly spent, the plan is still confirmed and the next import catches up.
      if (COMMIT_BUDGET_MS - (d.now().getTime() - startedAtMs) >= IMPORT_MIN_REMAINING_MS) {
        try {
          await d.importSite(client, siteId);
        } catch (error) {
          console.warn(`[TeslaSync] Import after confirming site ${siteId} failed`, error);
        }
      }
      return { outcome: 'confirmed', message: CONFIRMED_COPY, timeline: await timelineAfterSync(d, siteId, userId) };
    }

    recorded = true;
    await recordAttempt(d, attemptId, 'unconfirmed', written);
    return { outcome: 'unconfirmed', message: UNCONFIRMED_COPY, timeline: await timelineAfterSync(d, siteId, userId) };
  } catch (error) {
    if (!recorded) await recordAttempt(d, attemptId, 'unconfirmed', written);
    throw error;
  }
}
