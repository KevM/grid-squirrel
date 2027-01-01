import type {
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
} from '@/features/rate-plans/contracts/tariff-contract';

export type ReviewState =
  | { phase: 'idle' }
  | { phase: 'loading'; request: TariffSelectionRequest }
  | { phase: 'failed'; request: TariffSelectionRequest; message: string }
  | {
      phase: 'reviewing' | 'applying';
      request: TariffSelectionRequest;
      preview: TariffSelectionPreviewResponse;
      /** "I reviewed these changes": required to apply. */
      acknowledged: boolean;
      /** "I checked these details against my utility bill": optional and separate. */
      verified: boolean;
      /** The timeline changed under the review the owner saw, so this is a fresh one. */
      refreshed: boolean;
      applyError: string | null;
    };

export type ReviewAction =
  | { type: 'reset' }
  | { type: 'previewStarted'; request: TariffSelectionRequest }
  | { type: 'previewLoaded'; request: TariffSelectionRequest; preview: TariffSelectionPreviewResponse }
  | { type: 'previewFailed'; request: TariffSelectionRequest; message: string }
  | { type: 'setAcknowledged'; value: boolean }
  | { type: 'setVerified'; value: boolean }
  | { type: 'applyStarted' }
  | { type: 'applyStale'; preview: TariffSelectionPreviewResponse }
  | { type: 'applyFailed'; message: string };

export function sameRequest(a: TariffSelectionRequest, b: TariffSelectionRequest): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pendingRequest(state: ReviewState): TariffSelectionRequest | null {
  return state.phase === 'idle' ? null : state.request;
}

export function reviewReducer(state: ReviewState, action: ReviewAction): ReviewState {
  switch (action.type) {
    case 'reset':
      return { phase: 'idle' };
    case 'previewStarted':
      return { phase: 'loading', request: action.request };
    case 'previewLoaded':
    case 'previewFailed': {
      // A late answer for a request the owner has since changed is dropped.
      const current = pendingRequest(state);
      if (state.phase !== 'loading' || !current || !sameRequest(current, action.request)) return state;
      if (action.type === 'previewFailed') return { phase: 'failed', request: current, message: action.message };
      return {
        phase: 'reviewing',
        request: current,
        preview: action.preview,
        acknowledged: false,
        verified: false,
        refreshed: false,
        applyError: null,
      };
    }
    case 'setAcknowledged':
      return state.phase === 'reviewing' ? { ...state, acknowledged: action.value } : state;
    case 'setVerified':
      return state.phase === 'reviewing' ? { ...state, verified: action.value } : state;
    case 'applyStarted':
      return state.phase === 'reviewing' ? { ...state, phase: 'applying', applyError: null } : state;
    case 'applyStale':
      // Both choices were made against the old comparison, so they are asked for again.
      return state.phase === 'applying'
        ? { ...state, phase: 'reviewing', preview: action.preview, acknowledged: false, verified: false, refreshed: true }
        : state;
    case 'applyFailed':
      return state.phase === 'applying' ? { ...state, phase: 'reviewing', applyError: action.message } : state;
  }
}

/** A followed public fixed comparison plan changes with the utility, so it can't be checked against one bill. */
export function canVerifyAgainstBill(request: TariffSelectionRequest): boolean {
  return !(request.scope === 'reference' && request.effectiveTo === null && request.candidate.kind === 'public');
}

export function canApplyReview(state: ReviewState, request: TariffSelectionRequest): boolean {
  if (state.phase !== 'reviewing' || !state.acknowledged || !sameRequest(state.request, request)) return false;
  return request.candidate.kind !== 'restore_tesla' || state.preview.restoration.canApplyRestoration;
}

/**
 * Lets only the newest of several overlapping requests update the screen. `begin` returns a
 * guard for one request; its callback runs only if no later request began and none was cancelled.
 */
export function latestOnly() {
  let current = 0;
  return {
    begin(): (apply: () => void) => void {
      const mine = ++current;
      return apply => {
        if (mine === current) apply();
      };
    },
    cancel(): void {
      current++;
    },
  };
}
