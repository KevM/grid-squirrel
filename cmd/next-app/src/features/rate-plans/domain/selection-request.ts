import type {
  TariffSeasonInput,
  TariffSelectionCandidate,
  TariffSelectionCommit,
  TariffSelectionRequest,
} from '@/features/rate-plans/contracts/tariff-contract';
import {
  TariffValidationError,
  validateEffectiveDates,
  validateTariffPlanInput,
} from '@/features/rate-plans/domain/tariff-timeline';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates that both `effectiveFrom` and `effectiveTo` were explicitly supplied.
 * Never defaults missing dates from today, a public revision date, or a Tesla import date.
 * `effectiveTo: null` explicitly represents an ongoing range; `undefined` or `""` is rejected.
 */
export function validateSelectionDates(
  effectiveFrom: unknown,
  effectiveTo: unknown,
  todaySiteLocal: string
): { effectiveFrom: string; effectiveTo: string | null } {
  if (typeof effectiveFrom !== 'string' || effectiveFrom.trim().length === 0) {
    throw new TariffValidationError('An effective start date is required');
  }
  const normalizedFrom = effectiveFrom.trim();

  let normalizedTo: string | null;
  if (effectiveTo === null) {
    normalizedTo = null;
  } else if (typeof effectiveTo === 'string' && effectiveTo.trim().length > 0) {
    normalizedTo = effectiveTo.trim();
  } else {
    throw new TariffValidationError('An effective end date or ongoing range (null) must be explicitly specified');
  }

  validateEffectiveDates(normalizedFrom, normalizedTo, todaySiteLocal);
  return { effectiveFrom: normalizedFrom, effectiveTo: normalizedTo };
}

export function validateTariffSelectionRequest(
  raw: unknown,
  todaySiteLocal: string,
  options?: { allowMinuteResolution?: boolean }
): TariffSelectionRequest {
  if (!isPlainObject(raw)) {
    throw new TariffValidationError('Rate plan selection request must be an object');
  }

  const scope = raw.scope;
  if (scope !== 'actual' && scope !== 'reference') {
    throw new TariffValidationError('Rate plan selection scope must be "actual" or "reference"');
  }

  if (!('effectiveFrom' in raw) || !('effectiveTo' in raw)) {
    throw new TariffValidationError('Both effectiveFrom and effectiveTo must be explicitly provided');
  }
  const { effectiveFrom, effectiveTo } = validateSelectionDates(raw.effectiveFrom, raw.effectiveTo, todaySiteLocal);

  const rawCandidate = raw.candidate;
  if (!isPlainObject(rawCandidate) || typeof rawCandidate.kind !== 'string') {
    throw new TariffValidationError('Rate plan selection candidate is required');
  }

  let candidate: TariffSelectionCandidate;
  switch (rawCandidate.kind) {
    case 'public': {
      if ('seasons' in rawCandidate && rawCandidate.seasons !== undefined) {
        throw new TariffValidationError('Public rate plan candidates must reference a label rather than client-supplied rates');
      }
      if (typeof rawCandidate.label !== 'string' || rawCandidate.label.trim().length === 0) {
        throw new TariffValidationError('Public rate plan label is required');
      }
      candidate = { kind: 'public', label: rawCandidate.label.trim() };
      break;
    }
    case 'manual': {
      if (!Array.isArray(rawCandidate.seasons)) {
        throw new TariffValidationError('Rate plan must include 1–6 seasons');
      }
      for (const s of rawCandidate.seasons) {
        if (!isPlainObject(s)) {
          throw new TariffValidationError('Each season must be an object');
        }
        if (
          !Array.isArray(s.weekdayPeriods) ||
          !Array.isArray(s.weekendPeriods) ||
          !s.weekdayPeriods.every(isPlainObject) ||
          !s.weekendPeriods.every(isPlainObject)
        ) {
          throw new TariffValidationError('Each season must provide weekdayPeriods and weekendPeriods');
        }
      }
      const validated = validateTariffPlanInput(
        {
          name: typeof rawCandidate.name === 'string' ? rawCandidate.name : '',
          effectiveFrom,
          effectiveTo,
          seasons: rawCandidate.seasons as TariffSeasonInput[],
        },
        todaySiteLocal,
        options
      );
      candidate = {
        kind: 'manual',
        name: validated.name,
        seasons: validated.seasons,
      };
      break;
    }
    case 'restore_tesla': {
      if ('seasons' in rawCandidate && rawCandidate.seasons !== undefined) {
        throw new TariffValidationError('Restoration candidates must reference a saved original selection');
      }
      const id = rawCandidate.originalSelectionId;
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) {
        throw new TariffValidationError('originalSelectionId must be a positive integer');
      }
      candidate = { kind: 'restore_tesla', originalSelectionId: id };
      break;
    }
    default:
      throw new TariffValidationError(`Unsupported rate plan candidate kind: ${String(rawCandidate.kind)}`);
  }

  return { scope, candidate, effectiveFrom, effectiveTo };
}

export function validateTariffSelectionCommit(
  raw: unknown,
  todaySiteLocal: string
): TariffSelectionCommit {
  const base = validateTariffSelectionRequest(raw, todaySiteLocal);
  const record = raw as Record<string, unknown>;
  if (typeof record.expectedReviewHash !== 'string' || record.expectedReviewHash.trim().length === 0) {
    throw new TariffValidationError('expectedReviewHash is required to apply a reviewed rate plan change');
  }
  if (typeof record.verifiedAgainstBill !== 'boolean') {
    throw new TariffValidationError('verifiedAgainstBill must be explicitly provided as a boolean');
  }
  return {
    ...base,
    expectedReviewHash: record.expectedReviewHash.trim(),
    verifiedAgainstBill: record.verifiedAgainstBill,
  };
}
