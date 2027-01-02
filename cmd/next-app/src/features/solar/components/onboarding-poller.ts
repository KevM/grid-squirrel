import { isOnboardingActive } from '../domain/onboarding-state';
import type { SiteHistoryOnboardingRow, StoredHistorySummary } from '@/features/solar/contracts/history-onboarding';
import type { SiteSolarLayoutRow } from '../contracts/layout';
import type { SolarSystemPresentation } from '../presentation/solar-system-presentation';

export interface SolarSystemResponse {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  storedHistory?: StoredHistorySummary | null;
  presentation: SolarSystemPresentation;
}

type StepResponse = SolarSystemResponse & { outcome?: string; retryAfterSeconds?: number };

/**
 * The step body to apply, or null for an error response (e.g. 401 after the
 * session expires) so the banner keeps its last state instead of rendering a
 * body without a presentation. The 529 rate-limit response carries a full body.
 */
export function readStepResponse(status: number, body: unknown): StepResponse | null {
  if (!(status >= 200 && status < 300) && status !== 529) return null;
  if (!body || typeof body !== 'object') return null;
  const candidate = body as Partial<StepResponse>;
  if (!candidate.presentation || typeof candidate.presentation !== 'object') return null;
  return candidate as StepResponse;
}

const timing = {
  banner: { leased: 4000, active: 150 },
  settings: { leased: 3000, active: 200 },
};

function nextDelay(status: number, step: StepResponse, surface: keyof typeof timing, superseded: boolean) {
  if (status === 529 || step.outcome === 'rate_limited') {
    return Math.max(step.retryAfterSeconds ?? 60, 5) * 1000;
  }
  if (step.outcome === 'leased') return timing[surface].leased;
  if (step.outcome === 'waiting' && step.onboarding?.nextAttemptAt) {
    return Math.max(new Date(step.onboarding.nextAttemptAt).getTime() - Date.now(), 5000);
  }
  // An edit can invalidate a final snapshot without cancelling server backoff.
  if (superseded || isOnboardingActive(step.onboarding?.status)) {
    return timing[surface].active;
  }
  return null;
}

interface PollOptions {
  siteId: string;
  surface: keyof typeof timing;
  revision?: () => number;
  onStep: (snapshot: SolarSystemResponse, delay: number | null) => void;
}

export function startOnboardingPoll({ siteId, surface, revision, onStep }: PollOptions) {
  let stopped = false;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryAt = 0;

  function schedule(delay: number) {
    clearTimeout(timer);
    retryAt = Date.now() + delay;
    if (!stopped && document.visibilityState === 'visible') timer = setTimeout(step, delay);
  }

  async function step() {
    if (stopped || pending || document.visibilityState !== 'visible') return;
    pending = true;
    const before = revision?.();
    try {
      const response = await fetch(`/api/site/${siteId}/onboarding/step`, {
        method: 'POST', credentials: 'include',
      });
      if (stopped) return;
      const snapshot = readStepResponse(response.status, await response.json().catch(() => null));
      if (stopped) return;
      if (!snapshot) {
        if (response.status === 529) schedule(60_000);
        else if (response.status >= 500) schedule(10_000);
        return;
      }
      const superseded = before !== revision?.();
      const delay = nextDelay(response.status, snapshot, surface, superseded);
      if (!superseded) onStep(snapshot, delay);
      if (delay !== null) schedule(delay);
      else stop();
    } catch {
      if (!stopped) schedule(10_000);
    } finally {
      pending = false;
    }
  }

  function visibilityChanged() {
    clearTimeout(timer);
    if (!pending && document.visibilityState === 'visible') schedule(Math.max(0, retryAt - Date.now()));
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', visibilityChanged);
  }

  document.addEventListener('visibilitychange', visibilityChanged);
  if (surface === 'settings') schedule(250);
  else void step();
  return stop;
}
