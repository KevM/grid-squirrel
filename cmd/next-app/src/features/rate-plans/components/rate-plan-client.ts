import type {
  PublicUtilityPlansResponse,
  TariffAiHandoffPreviewResponse,
  TariffAiHandoffCommitRequest,
  TariffAiHandoffCommitResponse,
  SiteTariffsTimelineResponse,
  TariffSelectionCommit,
  TariffSelectionCommitResponse,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
} from '@/features/rate-plans/contracts/tariff-contract';
import type { TeslaSyncPreview, TeslaSyncResult } from '@/features/rate-plans/contracts/tariff-contract';

/** Browser calls to the existing site rate plan routes. The server owns every rule. */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type ClientError = { ok: false; status: number; message: string };
export type ClientResult<T> = { ok: true; data: T } | ClientError;

const UNAUTHORIZED = 'You no longer have access to this home. Sign in again to make changes.';
const OFFLINE = "Couldn't reach Grid Squirrel. Check your connection and try again.";

interface ErrorBody {
  error?: unknown;
  message?: unknown;
  code?: unknown;
  reason?: unknown;
  preview?: unknown;
}

async function readBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function errorMessage(status: number, body: unknown, fallback: string): string {
  if (status === 401 || status === 403) return UNAUTHORIZED;
  const b = (body ?? {}) as ErrorBody;
  if (typeof b.message === 'string' && b.message) return b.message;
  if (typeof b.error === 'string' && b.error && b.error !== 'unavailable') return b.error;
  return fallback;
}

type RawResult<T> = { ok: true; data: T } | (ClientError & { body: unknown });

async function send<T>(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit | undefined,
  fallback: string
): Promise<RawResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(url, { credentials: 'include', ...init });
  } catch {
    return { ok: false, status: 0, message: OFFLINE, body: null };
  }
  const body = await readBody(res);
  if (!res.ok) return { ok: false, status: res.status, message: errorMessage(res.status, body, fallback), body };
  return { ok: true, data: body as T };
}

async function call<T>(fetchImpl: FetchLike, url: string, init: RequestInit | undefined, fallback: string): Promise<ClientResult<T>> {
  const result = await send<T>(fetchImpl, url, init, fallback);
  return result.ok ? result : { ok: false, status: result.status, message: result.message };
}

const jsonPost = (body: unknown, method = 'POST'): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** A stale review requires a new acknowledgement. Never retry the write automatically. */
async function commitReview<T, P>(
  fetchImpl: FetchLike, url: string, commit: object, fallback: string, staleNotice?: string,
): Promise<ClientResult<T> | { ok: false; stale: P; notice?: string }> {
  const result = await send<T>(fetchImpl, url, jsonPost(commit), fallback);
  if (result.ok) return result;
  const body = (result.body ?? {}) as ErrorBody;
  if (result.status === 409 && body.code === 'REVIEW_STALE' && body.preview) {
    return {
      ok: false, stale: body.preview as P,
      ...(staleNotice && { notice: errorMessage(409, body, staleNotice) }),
    };
  }
  return { ok: false, status: result.status, message: result.message };
}

const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export function createRatePlanClient(siteId: string, fetchImpl: FetchLike = defaultFetch) {
  const base = `/api/site/${encodeURIComponent(siteId)}`;

  return {
    async loadTimeline(): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(fetchImpl, `${base}/tariffs`, undefined, "Couldn't load your rate plans.");
    },

    async retryReattribution(): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(fetchImpl, `${base}/tariffs/reattribute`, jsonPost({}), "Couldn't retry the rate plan update.");
    },

    async previewSelection(request: TariffSelectionRequest): Promise<ClientResult<TariffSelectionPreviewResponse>> {
      return call(fetchImpl, `${base}/tariffs/selection/preview`, jsonPost(request), "Couldn't prepare the review.");
    },

    commitSelection(commit: TariffSelectionCommit) {
      return commitReview<TariffSelectionCommitResponse, TariffSelectionPreviewResponse>(
        fetchImpl, `${base}/tariffs/selection`, commit, "Couldn't save this change. Nothing was changed."
      );
    },

    previewHandoff(rawInput: string): Promise<ClientResult<TariffAiHandoffPreviewResponse>> {
      return call(fetchImpl, `${base}/tariffs/ai-handoff/preview`, jsonPost({ rawInput }), 'Could not preview rate plan changes.');
    },

    commitHandoff(commit: TariffAiHandoffCommitRequest) {
      return commitReview<TariffAiHandoffCommitResponse, TariffAiHandoffPreviewResponse>(
        fetchImpl, `${base}/tariffs/ai-handoff/commit`, commit, 'Could not apply rate plan changes.',
        'Your rate plans changed while you were reviewing. Review the updated changes before applying.'
      );
    },

    async loadPublicPlans(effectiveDate: string): Promise<ClientResult<PublicUtilityPlansResponse>> {
      return call(
        fetchImpl,
        `${base}/utility/plans?effectiveDate=${encodeURIComponent(effectiveDate)}`,
        undefined,
        "Couldn't load utility plans."
      );
    },

    async searchUtilities(query: string): Promise<ClientResult<{ utilities: string[] }>> {
      return call(fetchImpl, `${base}/utility/search?q=${encodeURIComponent(query)}`, undefined, "Couldn't search utilities.");
    },

    async setUtility(name: string): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(fetchImpl, `${base}/utility`, jsonPost({ name }, 'PUT'), "Couldn't save your utility.");
    },

    /** The owner's explicit choice. Only a country code is sent, never a location. */
    async setCountry(countryCode: string): Promise<ClientResult<SiteTariffsTimelineResponse>> {
      return call(
        fetchImpl,
        `${base}/rate-country`,
        jsonPost({ countryCode, source: 'owner' }, 'PUT'),
        "Couldn't save your home's country."
      );
    },

    async refreshFromTesla(): Promise<ClientResult<{ timeline?: SiteTariffsTimelineResponse; updatedFromTesla?: boolean }>> {
      return call(fetchImpl, `${base}/refresh-tariffs`, { method: 'POST' }, "Couldn't check Tesla.");
    },

    /** Reads Tesla's plan fresh. A 409 means there is nothing Sync to Tesla can send now. */
    async teslaSyncPreview(): Promise<
      | { ok: true; data: TeslaSyncPreview }
      | { ok: false; unavailable: { reason: string; message: string } }
      | ClientError
    > {
      const result = await send<TeslaSyncPreview>(
        fetchImpl,
        `${base}/tariffs/tesla-sync/preview`,
        { method: 'POST' },
        "Couldn't check Tesla."
      );
      if (result.ok) return { ok: true, data: result.data };
      const body = (result.body ?? {}) as ErrorBody;
      if (result.status === 409 && body.error === 'unavailable') {
        return {
          ok: false,
          unavailable: { reason: String(body.reason ?? ''), message: result.message },
        };
      }
      return { ok: false, status: result.status, message: result.message };
    },

    /** The one Powerwall write. Sends the fingerprint of the preview the owner confirmed. */
    async teslaSyncCommit(fingerprint: string): Promise<ClientResult<TeslaSyncResult>> {
      return call(fetchImpl, `${base}/tariffs/tesla-sync`, jsonPost({ fingerprint }), "Sync to Tesla didn't finish. Try again in a moment.");
    },
  };
}

export type RatePlanClient = ReturnType<typeof createRatePlanClient>;
