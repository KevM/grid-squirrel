import type { PoolClient } from 'pg';
import { buildDefaultTariff, tariffContentHash } from '@/lib/importer/tariff-parser';
import { averageSell } from '../domain/effective-period';
import { roundRate } from '../domain/rate-precision';
import type { SitePublicConversionContext } from './selection-candidates';
import { hydrateTariffs } from './tariff-graph';

// The importer's synthetic default is never evidence of a real Tesla export credit.
export const DEFAULT_RATE_HASH = tariffContentHash(buildDefaultTariff('Default Rate'));

type Queryable = Pick<PoolClient, 'query'>;

// A dated review prefers the covering plan, then its preserved original. The history
// guide omits the date and always asks for the newest real Tesla version.
export async function loadTeslaFallbackTariff(client: Queryable, siteId: string, effectiveDate?: string) {
  const result = await client.query<{ id: number | null }>(
    `SELECT COALESCE(
       (SELECT p.tariff_id
        FROM "TariffEffectivePeriod" p
        JOIN "Tariff" t ON t.id = p.tariff_id
        WHERE p.site_id = $1 AND p.source = 'tesla' AND t.content_hash IS DISTINCT FROM $2
          AND p.effective_from <= $3::date AND (p.effective_to IS NULL OR p.effective_to >= $3::date)
        ORDER BY p.effective_from DESC, p.id DESC LIMIT 1),
       (SELECT o.original_tariff_id
        FROM "TariffSelectionOriginal" o
        JOIN "Tariff" t ON t.id = o.original_tariff_id
        WHERE o.site_id = $1 AND o.scope = 'actual' AND t.content_hash IS DISTINCT FROM $2
          AND o.effective_from <= $3::date AND (o.effective_to IS NULL OR o.effective_to >= $3::date)
        ORDER BY o.id DESC LIMIT 1),
       (SELECT id FROM "Tariff"
        WHERE site_id = $1 AND source = 'tesla' AND content_hash IS DISTINCT FROM $2
        ORDER BY updated DESC, id DESC LIMIT 1)
     ) AS id`,
    [siteId, DEFAULT_RATE_HASH, effectiveDate || null],
  );
  const id = result.rows[0]?.id;
  if (id == null) return null;
  const tariffs = await hydrateTariffs(client, [Number(id)]);
  return tariffs.get(Number(id)) ?? null;
}

export async function loadSiteSellFallbackOnClient(
  client: Queryable,
  siteId: string,
  effectiveDate?: string,
): Promise<SitePublicConversionContext> {
  const tariff = await loadTeslaFallbackTariff(client, siteId, effectiveDate);
  return tariff
    ? { fallbackSellRate: roundRate(averageSell(tariff)), hasTeslaSellFallback: true }
    : { fallbackSellRate: 0, hasTeslaSellFallback: false };
}
