import { isTeslaConnectionRequired } from '@/lib/tesla-refresh-outcome';
import { isTeslaAuthError, TeslaAuthError, TeslaRateLimitError } from '@/lib/tesla-fleet-errors';
import type { TeslaSyncFinalStatus } from './tesla-tariff-sync-repo';

export type TeslaSyncUnavailableReason =
  | 'no_active_plan'
  | 'no_difference'
  | 'not_tou_capable'
  | 'no_tesla_plan'
  | 'needs_reauth'
  | 'not_allowed'
  | 'tesla_unavailable';

export const UNAVAILABLE_COPY: Record<TeslaSyncUnavailableReason, string> = {
  no_active_plan: 'No rate plan covers today, so there is nothing to send.',
  no_difference: 'Tesla already has this plan.',
  not_tou_capable: "This Powerwall can't use rate plan schedules, so there is nothing to sync.",
  no_tesla_plan: 'Tesla has no rate plan to update yet.',
  needs_reauth: 'Reconnect Tesla to sync this plan.',
  not_allowed: "Tesla didn't let your account change this Powerwall. Nothing changed.",
  tesla_unavailable: 'Tesla is unavailable right now. Nothing changed on the Powerwall.',
};

const FAILED_COPY = "Sync to Tesla didn't finish. Try again in a moment.";

/** Raised when a plan cannot be sent right now. Preview throws it; commit turns it into an outcome. */
export class TeslaSyncUnavailableError extends Error {
  constructor(readonly reason: TeslaSyncUnavailableReason) {
    super(UNAVAILABLE_COPY[reason]);
    this.name = 'TeslaSyncUnavailableError';
  }
}

type TeslaFailureOutcome = 'not_allowed' | 'needs_reauth' | 'rejected' | 'failed';

const TESLA_API_ERROR = /^Tesla API Error: (\d{3}) ([\s\S]*)$/;

/** The text of Tesla's error body as plain words. Raw JSON and truncated bodies are never shown. */
function plainTeslaText(body: string): string | null {
  const trimmed = body.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return messageFromBody(parsed);
    } catch {
      return null;
    }
  }
  return trimmed.endsWith('...') ? null : trimmed;
}

function messageFromBody(parsed: unknown): string | null {
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  for (const key of ['error_description', 'error', 'message']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/**
 * Tesla's 4xx answer, other than auth. `text` is Tesla's reason in plain words, or null when the body had
 * none worth showing (the apps then use their own rejection copy). The TeslaClient error carries the status and body.
 */
export function teslaRejection(error: unknown): { text: string | null } | null {
  if (!(error instanceof Error)) return null;
  const match = TESLA_API_ERROR.exec(error.message);
  if (!match) return null;
  const status = Number(match[1]);
  if (status < 400 || status >= 500 || status === 401 || status === 403 || status === 429) return null;
  return { text: plainTeslaText(match[2]) };
}

export function classifyTeslaError(error: unknown): { outcome: TeslaFailureOutcome; message?: string } | null {
  if (error instanceof TeslaAuthError && error.status === 403) {
    return { outcome: 'not_allowed', message: UNAVAILABLE_COPY.not_allowed };
  }
  if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
    return { outcome: 'needs_reauth', message: UNAVAILABLE_COPY.needs_reauth };
  }
  const rejection = teslaRejection(error);
  if (rejection !== null) return rejection.text === null ? { outcome: 'rejected' } : { outcome: 'rejected', message: rejection.text };
  // A timeout can follow a successful write. Only a definite response ends the attempt.
  if (error instanceof TeslaRateLimitError || error instanceof TeslaAuthError) return { outcome: 'failed', message: FAILED_COPY };
  return null;
}

/** The stored attempt status for a failure. A lost Tesla session is recorded as failed. */
export function storedStatus(outcome: TeslaFailureOutcome): TeslaSyncFinalStatus {
  return outcome === 'needs_reauth' ? 'failed' : outcome;
}
