import type { TariffAiHandoffPreviewResponse as Preview } from '../contracts/tariff-contract';

export const initialReview = {
  rawInput: '',
  preview: null as Preview | null,
  phase: 'idle' as 'idle' | 'previewing' | 'applying',
  isAcknowledged: false,
  isVerifiedAgainstBill: false,
  staleNotice: null as string | null,
  errorMessage: null as string | null,
};

type Action =
  | { type: 'edit'; value: string }
  | { type: 'previewing' | 'applying' }
  | { type: 'review'; preview: Preview; notice?: string }
  | { type: 'acknowledge' | 'verify'; value: boolean }
  | { type: 'error'; message: string };

export function handoffReview(state: typeof initialReview, action: Action): typeof initialReview {
  switch (action.type) {
    case 'edit': return { ...initialReview, rawInput: action.value };
    case 'previewing': return { ...initialReview, rawInput: state.rawInput, phase: 'previewing' };
    case 'applying': return { ...state, phase: 'applying', errorMessage: null };
    case 'review':
      return { ...initialReview, rawInput: state.rawInput, preview: action.preview, staleNotice: action.notice ?? null };
    case 'acknowledge': return { ...state, isAcknowledged: action.value };
    case 'verify': return { ...state, isVerifiedAgainstBill: action.value };
    case 'error': return { ...state, phase: 'idle', errorMessage: action.message };
  }
}
