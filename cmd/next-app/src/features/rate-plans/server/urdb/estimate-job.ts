import * as client from '@/lib/urdb/client';
import { pool } from '@/lib/db';
import { SiteRepo } from '@/lib/site-repo';
import { checkIoDeadline, withIoDeadline } from '@/lib/io-deadline';
import type { SiteUtilityStatus } from '@/lib/db-types';
import { logEvent } from '@/lib/observability';
import { enqueueReattributionOnClient } from '@/features/rate-plans/server/tariff-reattribution-queue';
import { applyEstimatesOnClient, clearUnprotectedUrdbSourcesOnClient, upsertUrdbEstimateSourceOnClient } from '@/features/rate-plans/server/tariff-estimate-store';
import { bumpSiteTimelineRevisionOnClient } from '@/features/rate-plans/server/tariff-selection-store';
import { insertTariffGraph } from '@/features/rate-plans/server/tariff-graph';
import { loadExistingSpans } from '@/features/rate-plans/server/tariff-period-store';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff, isProtectedSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { urdbStartDate } from '@/features/rate-plans/domain/urdb/match';
import { deriveRatePlanEligibility, US_ELIGIBLE_COUNTRY_LIST } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { memoisedApi, type UrdbApi } from './memoised-api';
import { previewUrdbEstimatesForSite, type Preview } from './estimate-preview';

export async function runUrdbEstimatesForSite(siteId: string, api: UrdbApi, now: Date): Promise<{ status: SiteUtilityStatus; changedDays: number }> {
  const connection = await pool.connect();
  let claim = '';
  try {
    await connection.query('BEGIN');
    const site = await connection.query('SELECT id FROM "Site" WHERE id = $1 AND orphaned_at IS NULL FOR UPDATE', [siteId]);
    if (!site.rowCount) throw new Error('Site not found');
    const claimed = await connection.query<{ claim: string }>(`INSERT INTO "SiteUtility" (site_id, choice, status, updated_at) VALUES ($1, 'auto', 'running', clock_timestamp()) ON CONFLICT (site_id) DO UPDATE SET status = 'running', updated_at = clock_timestamp() WHERE "SiteUtility".status <> 'running' OR "SiteUtility".updated_at < now() - interval '5 minutes' RETURNING updated_at::text AS claim`, [siteId]);
    if (!claimed.rows[0]) { await connection.query('ROLLBACK'); return { status: 'running', changedDays: 0 }; }
    claim = claimed.rows[0].claim;
    await connection.query('COMMIT');
  } catch (error) { await connection.query('ROLLBACK'); throw error; } finally { connection.release(); }
  try {
    const preview = await previewUrdbEstimatesForSite(siteId, memoisedApi(api), now);
    checkIoDeadline();
    const write = await pool.connect();
    try {
      await write.query('BEGIN');
      const lockedSite = (
        await write.query<{ id: string; timezone: string | null; rate_country: string | null }>(
          'SELECT id, timezone, rate_country FROM "Site" WHERE id = $1 FOR UPDATE',
          [siteId]
        )
      ).rows[0];
      const current = await write.query<{ claim: string; choice: string; followed_label: string | null; followed_from: string | null }>(
        `SELECT updated_at::text AS claim, choice, urdb_reference_label AS followed_label,
                urdb_reference_from::text AS followed_from FROM "SiteUtility" WHERE site_id = $1 FOR UPDATE`,
        [siteId]
      );
      if (current.rows[0]?.claim !== claim) { await write.query('ROLLBACK'); return { status: 'pending', changedDays: 0 }; }
      checkIoDeadline();
      const writeEligibility = deriveRatePlanEligibility(lockedSite?.rate_country ?? null);
      const effectivePreview: Preview =
        writeEligibility === 'us'
          ? preview
          : {
              utilityName: null,
              status: 'ready',
              ownerPicked: false,
              fallbackTariffIds: [],
              planBackfill: null,
              anchors: [],
              actual: [],
              reference: [],
              changed: [],
              matchOutcomes: [],
            };
      const old = await write.query<{ tariff_id: number; role: string; urdb_label: string | null; content_hash: string | null; start_date: string }>(`SELECT u.tariff_id, u.role, u.urdb_label, t.content_hash, u.start_date::text FROM "TariffUrdbSource" u JOIN "Tariff" t ON t.id = u.tariff_id WHERE u.site_id = $1 AND u.role IN ('tesla_anchor', 'estimated_actual', 'estimated_reference', 'owner_selection')`, [siteId]);
      await clearUnprotectedUrdbSourcesOnClient(write, siteId);
      if (effectivePreview.planBackfill) {
        await write.query('UPDATE "Tariff" SET plan_name = $3, plan_code = $4 WHERE id = $1 AND site_id = $2 AND plan_name IS NULL AND plan_code IS NULL', [effectivePreview.planBackfill.tariffId, siteId, effectivePreview.planBackfill.name, effectivePreview.planBackfill.code]);
      }
      for (const anchor of effectivePreview.anchors) {
        await write.query(`INSERT INTO "TariffUrdbSource" (tariff_id, site_id, role, urdb_label, start_date, start_source, newer_urdb_label, newer_urdb_name, newer_urdb_start, is_current_estimate) VALUES ($1, $2, 'tesla_anchor', $3, $4::date, $5, $6, $7, $8::date, TRUE) ON CONFLICT (tariff_id) DO UPDATE SET role = EXCLUDED.role, urdb_label = EXCLUDED.urdb_label, start_date = EXCLUDED.start_date, start_source = EXCLUDED.start_source, newer_urdb_label = EXCLUDED.newer_urdb_label, newer_urdb_name = EXCLUDED.newer_urdb_name, newer_urdb_start = EXCLUDED.newer_urdb_start, is_current_estimate = TRUE`, [anchor.tariffId, siteId, anchor.label, anchor.startDate, anchor.startSource, anchor.newer?.label ?? null, anchor.newer?.name ?? null, anchor.newer ? urdbStartDate(anchor.newer) : null]);
      }
      const estimates = [...effectivePreview.actual, ...effectivePreview.reference];
      const reusedTariffIds = new Set<number>();
      for (const item of estimates) {
        const parsed = compileSeasonsToParsedTariff(item.name, item.seasons);
        const hash = tariffContentHash(parsed);
        const matching = old.rows.filter(row => row.role === item.role && row.urdb_label === item.span.rate.label
          && row.content_hash === hash && !reusedTariffIds.has(Number(row.tariff_id)));
        // A tariff ID can store only one source span. Reserve matching starts for their own spans
        // so a default revision can keep its identity even when it also reappears as a followed plan.
        const previous = matching.find(row => row.start_date === item.span.effectiveFrom)
          ?? matching.find(row => !estimates.some(estimate => estimate.role === row.role
            && estimate.span.rate.label === row.urdb_label && estimate.span.effectiveFrom === row.start_date));
        const tariffId = previous ? Number(previous.tariff_id) : await insertTariffGraph(write, siteId, parsed, 'estimated', null, false, hash);
        reusedTariffIds.add(tariffId);
        const { followed_label, followed_from } = current.rows[0];
        const suppliedByFollow = item.role === 'estimated_reference' && followed_from !== null
          && (item.span.effectiveTo === null || item.span.effectiveTo >= followed_from);
        await upsertUrdbEstimateSourceOnClient(write, siteId, tariffId, {
          role: item.role,
          label: item.span.rate.label,
          effectiveFrom: item.span.effectiveFrom,
          effectiveTo: item.span.effectiveTo,
          revisionStart: urdbStartDate(item.span.rate),
          followedReferenceLabel: suppliedByFollow ? followed_label : null,
        });
      }
      const today = siteLocalDateString(now, lockedSite?.timezone ?? 'UTC');
      const skipCoverageCheck = current.rows[0].choice === 'skipped' || writeEligibility !== 'us';
      const beforeCoverage = skipCoverageCheck ? [] : (await write.query<{ source: string; effective_from: string; effective_to: string | null; kind: string }>(`SELECT source, effective_from::text, effective_to::text, 'actual' AS kind FROM "TariffEffectivePeriod" WHERE site_id = $1 UNION ALL SELECT source, effective_from::text, effective_to::text, 'reference' AS kind FROM "TariffReferencePeriod" WHERE site_id = $1`, [siteId])).rows;
      if (effectivePreview.ownerPicked && effectivePreview.fallbackTariffIds.length) {
        // The importer creates a synthetic Tesla fallback when Tesla has no plan. Once an
        // owner picks a public plan, only overlapping, unedited fallback days are replaced.
        const currentSpans = await loadExistingSpans(write, siteId);
        for (const fallback of currentSpans.filter(row => row.source === 'tesla' && !isProtectedSpan(row) && effectivePreview.fallbackTariffIds.includes(row.tariffId))) {
          let parts = [{ from: fallback.effectiveFrom, to: fallback.effectiveTo }];
          for (const estimate of effectivePreview.actual) {
            const start = estimate.span.effectiveFrom;
            const finish = estimate.span.effectiveTo;
            parts = parts.flatMap(part => {
              if ((part.to !== null && part.to < start) || (finish !== null && finish < part.from)) return [part];
              const remaining: typeof parts = [];
              if (part.from < start) remaining.push({ from: part.from, to: addCalendarDays(start, -1) });
              if (finish !== null && (part.to === null || part.to > finish)) remaining.push({ from: addCalendarDays(finish, 1), to: part.to });
              return remaining;
            });
          }
          if (parts.length === 1 && parts[0].from === fallback.effectiveFrom && parts[0].to === fallback.effectiveTo) continue;
          await write.query('DELETE FROM "TariffEffectivePeriod" WHERE site_id = $1 AND id = $2', [siteId, fallback.id]);
          for (const part of parts) await write.query(`INSERT INTO "TariffEffectivePeriod" (site_id, tariff_id, effective_from, effective_to, source, updated_by_user_id, selection_id) VALUES ($1, $2, $3::date, $4::date, 'tesla', NULL, $5)`, [siteId, fallback.tariffId, part.from, part.to, fallback.selectionId ?? null]);
        }
      }

      const { changed } = await applyEstimatesOnClient(write, siteId, today);
      if (beforeCoverage.length) {
        const afterCoverage = (await write.query<{ effective_from: string; effective_to: string | null; kind: string }>(`SELECT effective_from::text, effective_to::text, 'actual' AS kind FROM "TariffEffectivePeriod" WHERE site_id = $1 UNION ALL SELECT effective_from::text, effective_to::text, 'reference' AS kind FROM "TariffReferencePeriod" WHERE site_id = $1`, [siteId])).rows;
        // An owner-followed plan that cannot be fetched intentionally leaves [from, ∞) uncovered: estimated
        // reference days there may go. Owner rows, actual days and reference days before `from` stay guarded.
        const followedFrom = current.rows[0].followed_label ? current.rows[0].followed_from : null;
        const guarded = beforeCoverage.flatMap(before => {
          if (!followedFrom || before.kind !== 'reference' || before.source !== 'estimated') return [before];
          if (before.effective_from >= followedFrom) return [];
          const last = addCalendarDays(followedFrom, -1);
          return [before.effective_to === null || before.effective_to > last ? { ...before, effective_to: last } : before];
        });
        for (const before of guarded) {
          let cursor = before.effective_from;
          const following = afterCoverage.filter(row => row.kind === before.kind).sort((a, b) => a.effective_from.localeCompare(b.effective_from));
          let covered = false;
          for (const row of following) {
            if (row.effective_to !== null && row.effective_to < cursor) continue;
            if (row.effective_from > cursor) break;
            if (row.effective_to === null || (before.effective_to !== null && row.effective_to >= before.effective_to)) { covered = true; break; }
            cursor = addCalendarDays(row.effective_to, 1);
          }
          if (!covered) throw new Error('URDB refresh would remove previously covered days');
        }
      }
      if (changed.length) {
        const fromDate = changed.reduce((min, range) => range.from < min ? range.from : min, changed[0].from);
        const toDate = changed.some(range => range.to === null) ? null : changed.reduce<string>((max, range) => range.to && range.to > max ? range.to : max, '');
        await enqueueReattributionOnClient(write, { siteId, fromDate, toDate, requestedByUserId: null, trigger: 'estimate' });
      }
      const nextCheckExpr = writeEligibility === 'us' ? "$4::timestamptz + interval '7 days'" : 'NULL';
      await write.query(`UPDATE "SiteUtility" SET urdb_utility = CASE WHEN choice = 'auto' THEN $2 ELSE urdb_utility END, status = $3, attempt_count = 0, last_error = NULL, checked_at = $4, next_check_at = ${nextCheckExpr}, updated_at = clock_timestamp() WHERE site_id = $1`, [siteId, effectivePreview.utilityName, effectivePreview.status, now]);
      await bumpSiteTimelineRevisionOnClient(write, siteId);
      checkIoDeadline();
      await write.query('COMMIT');
      new SiteRepo().invalidateCache(siteId);
      logEvent('info', 'urdb.site.completed', { siteId, actualCount: effectivePreview.actual.length, referenceCount: effectivePreview.reference.length, matchOutcomes: effectivePreview.matchOutcomes });
      const changedDays = changed.reduce((sum, range) => sum + Math.max(0, Math.floor((Date.parse(`${range.to ?? today}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86400000) + 1), 0);
      return { status: effectivePreview.status, changedDays };
    } catch (error) { await write.query('ROLLBACK'); throw error; } finally { write.release(); }
  } catch (error) {
    await pool.query(`UPDATE "SiteUtility" SET status = 'failed', attempt_count = attempt_count + 1, last_error = $3, next_check_at = $4::timestamptz + LEAST(interval '7 days', interval '1 hour' * power(2, LEAST(attempt_count + 1, 8))), updated_at = clock_timestamp() WHERE site_id = $1 AND updated_at::text = $2 AND status = 'running'`, [siteId, claim, error instanceof Error ? error.message.slice(0, 500) : 'Unknown error', now]);
    throw error;
  }
}
export async function runUrdbEstimatesCron(opts: { maxTimeMs: number; maxSites: number; api?: UrdbApi }): Promise<{ checked: number; sites: Array<{ siteId: string; status: SiteUtilityStatus }>; stopped?: 'time' | 'disabled' }> {
  if (!process.env.OPENEI_API_KEY && !opts.api) { logEvent('info', 'urdb.disabled', {}); return { checked: 0, sites: [], stopped: 'disabled' }; }
  const start = Date.now();
  const due = await pool.query<{ id: string }>(
    `SELECT s.id
     FROM "Site" s
     LEFT JOIN "SiteUtility" u ON u.site_id = s.id
     WHERE s.orphaned_at IS NULL
       AND (
         (
           s.rate_country = ANY($2::text[])
           AND (
             u.site_id IS NULL
             OR u.status = 'pending'
             OR (u.status = 'running' AND u.updated_at < now() - interval '5 minutes')
             OR (u.status IN ('ready', 'needs_utility', 'needs_plan', 'failed') AND u.next_check_at <= now())
           )
         )
         OR (
           (s.rate_country IS NULL OR NOT (s.rate_country = ANY($2::text[])))
           AND (
             u.status IN ('pending', 'needs_utility', 'needs_plan', 'failed')
             OR (u.status = 'running' AND u.updated_at < now() - interval '5 minutes')
             OR (u.status = 'ready' AND u.next_check_at IS NOT NULL AND u.next_check_at <= now())
             OR EXISTS (
               SELECT 1
               FROM "TariffEffectivePeriod" p
               LEFT JOIN "TariffSelection" ts ON ts.id = p.selection_id
               WHERE p.site_id = s.id
                 AND p.source = 'estimated'
                 AND p.updated_by_user_id IS NULL
                 AND COALESCE(ts.choice_kind, 'automatic') <> 'owner'
             )
             OR EXISTS (
               SELECT 1
               FROM "TariffReferencePeriod" r
               LEFT JOIN "TariffSelection" ts ON ts.id = r.selection_id
               WHERE r.site_id = s.id
                 AND r.source = 'estimated'
                 AND r.updated_by_user_id IS NULL
                 AND COALESCE(ts.choice_kind, 'automatic') <> 'owner'
             )
           )
         )
       )
     -- An owner may be waiting on a new or pending site (a utility, plan or country just changed);
     -- run those before routine rechecks and cleanup, which can be a long backlog.
     ORDER BY (u.site_id IS NULL OR u.status = 'pending') DESC, u.updated_at NULLS FIRST
     LIMIT $1`,
    [opts.maxSites, [...US_ELIGIBLE_COUNTRY_LIST]]
  );
  const sites: Array<{ siteId: string; status: SiteUtilityStatus }> = [];
  for (const row of due.rows) {
    if (Date.now() - start >= opts.maxTimeMs) return { checked: sites.length, sites, stopped: 'time' };
    checkIoDeadline();
    try { const remaining = opts.maxTimeMs - (Date.now() - start); const result = await withIoDeadline(remaining, () => runUrdbEstimatesForSite(row.id, opts.api ?? client, new Date())); sites.push({ siteId: row.id, status: result.status }); }
    catch { sites.push({ siteId: row.id, status: 'failed' }); }
  }
  return { checked: sites.length, sites };
}
