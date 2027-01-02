import type { PoolClient } from 'pg';

// Country changes and cron cleanup may only replace automatic, untouched periods.
// The site expression is either a query parameter or the outer cron site's ID.
export function hasAutomaticPeriodsSql(site: '$1' | 's.id'): string {
  return ['TariffEffectivePeriod', 'TariffReferencePeriod'].map(table => `EXISTS (
    SELECT 1 FROM "${table}" r
    LEFT JOIN "TariffSelection" ts ON ts.id = r.selection_id
    WHERE r.site_id = ${site} AND r.source = 'estimated'
      AND r.updated_by_user_id IS NULL
      AND COALESCE(ts.choice_kind, 'automatic') <> 'owner'
  )`).join(' OR ');
}

// Source protection spans both timelines. Any owner selection or edited
// period preserves the source even after it stops supplying estimates.
const estimateRole = `u.role IN ('estimated_actual', 'estimated_reference')`;
const protectedSource = `(
  EXISTS (
    SELECT 1 FROM "TariffSelection" s
    WHERE s.tariff_id = u.tariff_id AND s.site_id = u.site_id AND s.choice_kind = 'owner'
  ) OR EXISTS (
    SELECT 1 FROM "TariffEffectivePeriod" p
    WHERE p.tariff_id = u.tariff_id AND p.site_id = u.site_id AND p.updated_by_user_id IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM "TariffReferencePeriod" rp
    WHERE rp.tariff_id = u.tariff_id AND rp.site_id = u.site_id AND rp.updated_by_user_id IS NOT NULL
  )
)`;
const removableSource = `u.site_id = $1 AND (
  u.role = 'tesla_anchor' OR (${estimateRole} AND NOT ${protectedSource})
)`;

export async function hasUnprotectedPublicStateOnClient(client: Pick<PoolClient, 'query'>, siteId: string) {
  const res = await client.query(
    `SELECT 1 AS found WHERE ${hasAutomaticPeriodsSql('$1')}
       OR EXISTS (SELECT 1 FROM "TariffUrdbSource" u WHERE ${removableSource})`,
    [siteId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function clearUnprotectedUrdbSourcesOnClient(client: Pick<PoolClient, 'query'>, siteId: string) {
  await client.query(
    `UPDATE "TariffUrdbSource" u SET is_current_estimate = FALSE
     WHERE u.site_id = $1 AND ${estimateRole} AND u.is_current_estimate = TRUE AND ${protectedSource}`,
    [siteId],
  );
  await client.query(`DELETE FROM "TariffUrdbSource" u WHERE ${removableSource}`, [siteId]);
}
