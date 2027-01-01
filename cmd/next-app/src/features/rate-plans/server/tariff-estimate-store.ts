import { layoutTimeline } from '@/features/rate-plans/domain/tariff-estimates';
import type { PoolClient } from 'pg';
import { loadExistingSpans, applySpanMutationPlan, recomputeIsCurrentTariff } from './tariff-period-store';

type UrdbEstimateSource = {
  role: 'estimated_actual' | 'estimated_reference';
  label: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  revisionStart: string | null;
  followedReferenceLabel: string | null;
};

export async function upsertUrdbEstimateSourceOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string,
  tariffId: number,
  source: UrdbEstimateSource
): Promise<void> {
  await client.query(
    `INSERT INTO "TariffUrdbSource" (
       tariff_id, site_id, role, urdb_label, start_date, end_date, start_source,
       revision_start, is_current_estimate, followed_reference_label
     ) VALUES ($1, $2, $3, $4, $5::date, $6::date, 'urdb', $7::date, TRUE, $8)
     ON CONFLICT (tariff_id) DO UPDATE SET
       role = EXCLUDED.role, urdb_label = EXCLUDED.urdb_label,
       start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date,
       start_source = EXCLUDED.start_source, revision_start = EXCLUDED.revision_start,
       is_current_estimate = TRUE, followed_reference_label = EXCLUDED.followed_reference_label`,
    [tariffId, siteId, source.role, source.label, source.effectiveFrom, source.effectiveTo,
      source.revisionStart, source.followedReferenceLabel]
  );
}

export async function clearUnprotectedUrdbSourcesOnClient(
  client: Pick<PoolClient, 'query'>,
  siteId: string
): Promise<void> {
  await client.query(
    `UPDATE "TariffUrdbSource" u
     SET is_current_estimate = FALSE
     WHERE u.site_id = $1
       AND u.role IN ('estimated_actual', 'estimated_reference')
       AND u.is_current_estimate = TRUE
       AND (
         EXISTS (
           SELECT 1 FROM "TariffSelection" s
           WHERE s.tariff_id = u.tariff_id AND s.site_id = u.site_id AND s.choice_kind = 'owner'
         )
         OR EXISTS (
           SELECT 1 FROM "TariffEffectivePeriod" p
           WHERE p.tariff_id = u.tariff_id AND p.site_id = u.site_id AND p.updated_by_user_id IS NOT NULL
         )
         OR EXISTS (
           SELECT 1 FROM "TariffReferencePeriod" rp
           WHERE rp.tariff_id = u.tariff_id AND rp.site_id = u.site_id AND rp.updated_by_user_id IS NOT NULL
         )
       )`,
    [siteId]
  );

  await client.query(
    `DELETE FROM "TariffUrdbSource" u
     WHERE u.site_id = $1
       AND (
         u.role = 'tesla_anchor'
         OR (
           u.role IN ('estimated_actual', 'estimated_reference')
           AND NOT EXISTS (
             SELECT 1 FROM "TariffSelection" s
             WHERE s.tariff_id = u.tariff_id AND s.site_id = u.site_id AND s.choice_kind = 'owner'
           )
           AND NOT EXISTS (
             SELECT 1 FROM "TariffEffectivePeriod" p
             WHERE p.tariff_id = u.tariff_id AND p.site_id = u.site_id AND p.updated_by_user_id IS NOT NULL
           )
           AND NOT EXISTS (
             SELECT 1 FROM "TariffReferencePeriod" rp
             WHERE rp.tariff_id = u.tariff_id AND rp.site_id = u.site_id AND rp.updated_by_user_id IS NOT NULL
           )
         )
       )`,
    [siteId]
  );
}

/**
 * Lays estimates into the days owner and Tesla spans leave uncovered. `reference` scope is for
 * reference plan edits: it leaves the actual timeline and `is_current` untouched.
 */
export async function applyEstimatesOnClient(
  client: PoolClient, siteId: string, today: string, scope: 'all' | 'reference' = 'all'
): Promise<{ changed: Array<{ from: string; to: string | null }> }> {
  const sources = await client.query<{ tariff_id: number; role: string; start_date: string; end_date: string | null }>(
    `SELECT tariff_id, role, start_date::text, end_date::text
     FROM "TariffUrdbSource"
     WHERE site_id = $1 AND is_current_estimate = TRUE
     ORDER BY created_at DESC, tariff_id DESC`,
    [siteId]
  );
  const reference = await loadExistingSpans(client, siteId, 'reference');
  const desired = (role: string) => sources.rows.filter(row => row.role === role).map(row => ({ tariffId: Number(row.tariff_id), effectiveFrom: row.start_date, effectiveTo: row.end_date }));
  const anchors = sources.rows.filter(row => row.role === 'tesla_anchor').map(row => ({ tariffId: Number(row.tariff_id), startDate: row.start_date }));
  const referenceLayout = layoutTimeline(reference, [], desired('estimated_reference'));
  await applySpanMutationPlan(client, siteId, referenceLayout, 'reference');
  if (scope === 'reference') return { changed: [] };
  const actualLayout = layoutTimeline(await loadExistingSpans(client, siteId), anchors, desired('estimated_actual'));
  await applySpanMutationPlan(client, siteId, actualLayout);
  await recomputeIsCurrentTariff(client, siteId, today);
  return { changed: actualLayout.changed };
}
