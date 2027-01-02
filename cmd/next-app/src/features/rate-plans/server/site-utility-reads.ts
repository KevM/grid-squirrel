import { pool } from '@/lib/db';
import type { RateCountrySource, RatePlanEligibility } from '@/lib/db-types';
import type { SiteRateCountryDTO } from '../contracts/tariff-contract';
import { deriveRatePlanEligibility } from '../domain/rate-plan-eligibility';
import { toIsoOrNull } from './period-row';
import { rateCountryResponse } from './rate-country-response';
import { TariffNotFoundError } from './tariff-not-found';
import type { FollowedReferencePlan } from './tariff-selection';

export interface SiteUtilityContextResult {
  name: string | null;
  timezone: string;
  currency?: string;
  choice?: 'auto' | 'owner' | 'skipped' | null;
  followedReference?: FollowedReferencePlan;
  rateCountry?: string | null;
  rateCountrySource?: RateCountrySource | null;
  rateCountryUpdatedAt?: string | null;
  eligibility?: RatePlanEligibility;
}

export async function getSiteUtilityContext(siteId: string): Promise<SiteUtilityContextResult | null> {
  const result = await pool.query<{
    name: string | null;
    timezone: string;
    currency: string;
    choice: 'auto' | 'owner' | 'skipped' | null;
    urdb_reference_label: string | null;
    urdb_reference_from: string | null;
    rate_country: string | null;
    rate_country_source: RateCountrySource | null;
    rate_country_updated_at: Date | string | null;
  }>(
    `SELECT u.urdb_utility AS name,
            s.timezone,
            COALESCE(s.json -> 'tariff_content_v2' ->> 'currency', s.json ->> 'currency', 'USD') AS currency,
            u.choice,
            u.urdb_reference_label,
            u.urdb_reference_from::text AS urdb_reference_from,
            s.rate_country,
            s.rate_country_source,
            s.rate_country_updated_at
     FROM "Site" s
     LEFT JOIN "SiteUtility" u ON u.site_id = s.id
     WHERE s.id = $1`,
    [siteId]
  );
  const row = result.rows[0];
  if (!row) return null;
  const rateCountry = row.rate_country ?? null;
  return {
    name: row.name,
    timezone: row.timezone,
    currency: row.currency,
    choice: row.choice,
    followedReference: { label: row.urdb_reference_label ?? null, from: row.urdb_reference_from ?? null },
    rateCountry,
    rateCountrySource: row.rate_country_source ?? null,
    rateCountryUpdatedAt: toIsoOrNull(row.rate_country_updated_at),
    eligibility: deriveRatePlanEligibility(rateCountry),
  };
}

export async function getSiteRateCountry(siteId: string): Promise<SiteRateCountryDTO> {
  const res = await pool.query<{
    rate_country: string | null;
    rate_country_source: RateCountrySource | null;
    rate_country_updated_at: Date | string | null;
  }>(
    `SELECT rate_country, rate_country_source, rate_country_updated_at
     FROM "Site" WHERE id = $1`,
    [siteId]
  );
  const row = res.rows[0];
  if (!row) throw new TariffNotFoundError('Site not found');
  return rateCountryResponse(row.rate_country ?? null, row.rate_country_source ?? null, row.rate_country_updated_at);
}

export async function getSiteUtility(siteId: string): Promise<string | null> {
  const result = await pool.query<{ urdb_utility: string | null }>('SELECT urdb_utility FROM "SiteUtility" WHERE site_id = $1', [siteId]);
  return result.rows[0]?.urdb_utility ?? null;
}
