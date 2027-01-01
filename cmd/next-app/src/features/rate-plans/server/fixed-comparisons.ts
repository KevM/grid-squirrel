import type { PoolClient } from 'pg';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import type { ExpandedRevision } from '@/features/rate-plans/server/urdb/history-expand';
import type { TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import { UtilityChangedError } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { addCalendarDays } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff } from '@/features/rate-plans/domain/tariff-timeline';
import { insertTariffGraph } from './tariff-graph';
import { upsertUrdbEstimateSourceOnClient, applyEstimatesOnClient } from './tariff-estimate-store';
import { bumpSiteTimelineRevisionOnClient, insertTariffSelectionOnClient } from './tariff-selection-store';
import { applyTariffSelectionOnClient } from './apply-selection';

/**
 * Turns the estimated reference rows the followed label laid over [from, before) into owner selections,
 * so ending the follow keeps the owner's choice for those days. Rows reaching past `before` end the day before.
 * A row that began before `from` (the followed plan merged with the default before it) keeps its earlier part as estimated.
 */
async function keepFollowedRangeAsOwnerChoiceOnClient(client: PoolClient, siteId: string, userId: string, followed: { label: string; from: string }, before: string): Promise<void> {
  const { label, from } = followed;
  const rows = (await client.query<{
    id: number; tariff_id: number; effective_from: string; effective_to: string | null;
    urdb_label: string | null; revision_start: string | null; utility_name: string | null; content_hash: string | null;
  }>(
    `SELECT p.id, p.tariff_id, p.effective_from::text, p.effective_to::text,
            u.urdb_label, u.revision_start::text, su.urdb_utility AS utility_name, t.content_hash
     FROM "TariffReferencePeriod" p
     JOIN "Tariff" t ON t.id = p.tariff_id
     LEFT JOIN "SiteUtility" su ON su.site_id = p.site_id
     JOIN "TariffUrdbSource" u ON u.tariff_id = p.tariff_id AND u.site_id = p.site_id
       AND u.role = 'estimated_reference' AND u.followed_reference_label = $4
     LEFT JOIN "TariffSelection" s ON s.id = p.selection_id
     WHERE p.site_id = $1 AND p.source = 'estimated' AND COALESCE(s.choice_kind, 'automatic') <> 'owner'
       AND p.effective_from < $3::date AND (p.effective_to IS NULL OR p.effective_to >= $2::date)
     ORDER BY p.effective_from`,
    [siteId, from, before, label]
  )).rows;
  for (const row of rows) {
    const to = row.effective_to === null || row.effective_to >= before ? addCalendarDays(before, -1) : row.effective_to;
    const clippedFrom = row.effective_from < from ? from : row.effective_from;
    const selectionId = await insertTariffSelectionOnClient(client, {
      siteId,
      scope: 'reference',
      tariffId: Number(row.tariff_id),
      effectiveFrom: clippedFrom,
      effectiveTo: to,
      source: 'estimated',
      choiceKind: 'owner',
      candidateKind: 'public',
      selectedByUserId: userId,
      urdbLabel: row.urdb_label,
      utilityName: row.utility_name,
      revisionStart: row.revision_start,
      exportRateProvenance: 'published',
      selectedContentHash: row.content_hash,
    });
    if (clippedFrom === row.effective_from) {
      await client.query(
        `UPDATE "TariffReferencePeriod" SET effective_to = $2::date, selection_id = $3, updated_by_user_id = $4 WHERE id = $1`,
        [row.id, to, selectionId, userId]
      );
      continue;
    }
    // Shrink first: periods of a site may not overlap.
    await client.query(`UPDATE "TariffReferencePeriod" SET effective_to = $2::date WHERE id = $1`, [row.id, addCalendarDays(from, -1)]);
    await client.query(
      `INSERT INTO "TariffReferencePeriod"(site_id, tariff_id, effective_from, effective_to, updated_by_user_id, source, selection_id)
       VALUES ($1, $2, $3::date, $4::date, $5, 'estimated', $6)`,
      [siteId, Number(row.tariff_id), clippedFrom, to, userId, selectionId]
    );
  }
}

/** A fixed comparison plan the owner chose for one period of the rate plan history guide. */
export type FixedComparisonWrite = { from: string; to: string | null } & (
  | { kind: 'public'; revisions: ExpandedRevision[]; label: string }
  | { kind: 'manual'; name: string; buyRate: number; sellRate: number }
);

type FollowedReferenceRevision = Pick<ExpandedRevision, 'label' | 'name' | 'seasons' | 'from' | 'to'> & {
  revisionStart: string | null;
};

/** Keeps the prefix of any current estimate that straddles the replacement date. */
async function truncateComparisonEstimatesOnClient(client: PoolClient, siteId: string, from: string): Promise<void> {
  await client.query(
    `UPDATE "TariffUrdbSource"
     SET is_current_estimate = start_date < $2::date,
         end_date = CASE WHEN start_date < $2::date THEN $2::date - 1 ELSE end_date END
     WHERE site_id = $1 AND role = 'estimated_reference' AND is_current_estimate
       AND (end_date IS NULL OR end_date >= $2::date)`,
    [siteId, from]
  );
}

export async function clearSupersededFollowOnClient(client: PoolClient, siteId: string, from: string): Promise<boolean> {
  const cleared = await client.query(
    `UPDATE "SiteUtility" SET urdb_reference_label = NULL, urdb_reference_from = NULL,
        status = 'pending', attempt_count = 0, next_check_at = NULL, updated_at = clock_timestamp()
     WHERE site_id = $1 AND urdb_reference_from >= $2::date`,
    [siteId, from]
  );
  if (!cleared.rowCount) return false;
  await truncateComparisonEstimatesOnClient(client, siteId, from);
  return true;
}

/** Saves the reviewed reference estimates now and schedules the follow to pick up future revisions. */
export async function setFollowedReferenceLabelOnClient(
  client: PoolClient,
  siteId: string,
  userId: string,
  label: string,
  from: string,
  options: { expectedUtility?: string; revisions?: FollowedReferenceRevision[] } = {}
): Promise<void> {
  const previous = (await client.query<{ label: string; from: string }>(
    `SELECT urdb_reference_label AS label, urdb_reference_from::text AS from
     FROM "SiteUtility" WHERE site_id = $1 AND urdb_reference_label IS NOT NULL FOR UPDATE`,
    [siteId]
  )).rows[0];
  const updated = await client.query(
    `UPDATE "SiteUtility" SET urdb_reference_label = $2, urdb_reference_from = $3::date,
        status = 'pending', attempt_count = 0, next_check_at = NULL, updated_by_user_id = $4, updated_at = clock_timestamp()
     WHERE site_id = $1 AND choice <> 'skipped' AND ($5::text IS NULL OR urdb_utility = $5)`,
    [siteId, label, from, userId, options.expectedUtility ?? null]
  );
  if (!updated.rowCount) throw new UtilityChangedError('Utility changed. Start again.');

  // Keep only estimates the previous follow supplied when moving its start later.
  if (previous && previous.from < from) await keepFollowedRangeAsOwnerChoiceOnClient(client, siteId, userId, previous, from);
  const owned = `(p.source <> 'estimated' OR EXISTS (SELECT 1 FROM "TariffSelection" s WHERE s.id = p.selection_id AND s.choice_kind = 'owner'))`;
  await client.query(`DELETE FROM "TariffReferencePeriod" p WHERE p.site_id = $1 AND p.effective_from >= $2::date AND ${owned}`, [siteId, from]);
  await client.query(
    `UPDATE "TariffReferencePeriod" p SET effective_to = ($2::date - 1) WHERE p.site_id = $1 AND p.effective_from < $2::date AND (p.effective_to IS NULL OR p.effective_to >= $2::date) AND ${owned}`,
    [siteId, from]
  );

  await truncateComparisonEstimatesOnClient(client, siteId, from);
  const reusedTariffIds = new Set<number>();
  for (const revision of options.revisions ?? []) {
    const parsed = compileSeasonsToParsedTariff(revision.name, revision.seasons);
    const hash = tariffContentHash(parsed);
    const existing = (await client.query<{ tariff_id: number }>(
      `SELECT u.tariff_id FROM "TariffUrdbSource" u JOIN "Tariff" t ON t.id = u.tariff_id
       WHERE u.site_id = $1 AND u.role = 'estimated_reference' AND u.urdb_label = $2
         AND u.start_date = $3::date AND t.content_hash = $4
       ORDER BY u.tariff_id DESC`,
      [siteId, revision.label, revision.from, hash]
    )).rows.find(row => !reusedTariffIds.has(Number(row.tariff_id)));
    const tariffId = existing ? Number(existing.tariff_id) : await insertTariffGraph(client, siteId, parsed, 'estimated', null, false, hash);
    reusedTariffIds.add(tariffId);
    await upsertUrdbEstimateSourceOnClient(client, siteId, tariffId, {
      role: 'estimated_reference',
      label: revision.label,
      effectiveFrom: revision.from,
      effectiveTo: revision.to,
      revisionStart: revision.revisionStart,
      followedReferenceLabel: label,
    });
  }
  // The reference-only layout does not use the calendar date.
  await applyEstimatesOnClient(client, siteId, from, 'reference');
  await bumpSiteTimelineRevisionOnClient(client, siteId);
}

const flatFixedSeasons = (buyRate: number, sellRate: number): TariffSeasonInput[] => {
  const window = { touName: 'OFF_PEAK' as const, fromHour: 0, fromMinute: 0, toHour: 24, toMinute: 0, buyRate, sellRate };
  return [{ name: 'All Year', fromMonth: 1, toMonth: 12, weekdayPeriods: [window], weekendPeriods: [window] }];
};

/** Writes the owner's fixed comparison plans; open utility plans are followed, everything else becomes an owner reference period. */
export async function writeFixedComparisonsOnClient(client: PoolClient, siteId: string, userId: string, today: string, utility: string, fixed: FixedComparisonWrite[]): Promise<void> {
  for (const write of fixed) {
    if (write.kind === 'public' && write.to === null) {
      await setFollowedReferenceLabelOnClient(client, siteId, userId, write.label, write.from, { revisions: write.revisions });
      continue;
    }
    if (write.kind === 'manual' && write.to === null) await clearSupersededFollowOnClient(client, siteId, write.from);
    const candidates = write.kind === 'public'
      ? write.revisions.map(revision => ({
        from: revision.from,
        to: revision.to,
        candidate: { kind: 'public' as const, name: revision.name, seasons: revision.seasons, urdbLabel: revision.label, utilityName: utility, revisionStart: revision.revisionStart, exportRateProvenance: 'published' as const },
      }))
      : [{ from: write.from, to: write.to, candidate: { kind: 'manual' as const, name: write.name, seasons: flatFixedSeasons(write.buyRate, write.sellRate) } }];
    for (const { from, to, candidate } of candidates) {
      await applyTariffSelectionOnClient(client, siteId, today, { scope: 'reference', effectiveFrom: from, effectiveTo: to, userId, verifiedAgainstBill: false, candidate });
    }
  }
}
