import type { PoolClient } from 'pg';
import { MAX_PLAN_NAME_LENGTH, TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';

/** Rate plan names are unique per site (ignoring case and edge spaces) so they never get confused. */
async function planNameTaken(
  client: PoolClient,
  siteId: string,
  name: string,
  exceptTariffId: number | null
): Promise<boolean> {
  const clash = await client.query(
    `SELECT 1 FROM "TariffEffectivePeriod" p JOIN "Tariff" t ON t.id = p.tariff_id
     WHERE p.site_id = $1 AND p.source <> 'estimated' AND lower(btrim(t.name)) = lower(btrim($2))
       AND ($3::int IS NULL OR t.id <> $3)
     LIMIT 1`,
    [siteId, name, exceptTariffId]
  );
  return (clash.rowCount ?? 0) > 0;
}

export async function assertPlanNameAvailable(
  client: PoolClient,
  siteId: string,
  name: string,
  exceptTariffId: number | null
): Promise<void> {
  if (await planNameTaken(client, siteId, name, exceptTariffId)) {
    throw new TariffValidationError(`A rate plan named "${name.trim()}" already exists. Choose a different name.`);
  }
}

/**
 * Revisions of one public plan share its name, so converting a second one (often a dates-only
 * edit with no name field) would clash with the first. Keep the name, adding the start year.
 */
export async function availableEstimateName(client: PoolClient, siteId: string, name: string, effectiveFrom: string): Promise<string> {
  const base = name.trim();
  // URDB names are already cut to the 64-character limit, so shorten the base to fit the suffix.
  const withSuffix = (suffix: string) => `${base.slice(0, MAX_PLAN_NAME_LENGTH - suffix.length).trimEnd()}${suffix}`;
  const candidates = [base, withSuffix(` (${effectiveFrom.slice(0, 4)})`), withSuffix(` (${effectiveFrom})`)];
  for (const candidate of candidates) {
    if (!(await planNameTaken(client, siteId, candidate, null))) return candidate;
  }
  for (let suffix = 2; ; suffix++) {
    const candidate = withSuffix(` (${effectiveFrom}, ${suffix})`);
    if (!(await planNameTaken(client, siteId, candidate, null))) return candidate;
  }
}
