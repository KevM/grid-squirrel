import type { RateCountrySource } from '@/lib/db-types';
import type { SiteRateCountryDTO } from '../contracts/tariff-contract';
import { deriveRatePlanEligibility } from '../domain/rate-plan-eligibility';
import { toIsoOrNull } from './period-row';

export function rateCountryResponse(
  countryCode: string | null,
  source: RateCountrySource | null,
  updatedAt: Date | string | null,
): SiteRateCountryDTO {
  return {
    countryCode,
    source: countryCode ? source : null,
    updatedAt: toIsoOrNull(updatedAt),
    eligibility: deriveRatePlanEligibility(countryCode),
  };
}
