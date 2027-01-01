import { pool } from '@/lib/db';
import { checkIoDeadline } from '@/lib/io-deadline';
import type { SiteUtilityRow, SiteUtilityStatus, Tariff } from '@/lib/db-types';
import { actualSellRateForDate, averageSell } from '../../domain/effective-period';
import { hydrateTariffs } from '@/features/rate-plans/server/tariff-graph';
import { loadExistingSpans } from '@/features/rate-plans/server/tariff-period-store';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff, isProtectedSpan, validateTariffPlanInput } from '@/features/rate-plans/domain/tariff-timeline';
import { buildDefaultTariff, parseTariffContent, tariffContentHash, type ParsedTariff } from '@/lib/importer/tariff-parser';
import type { TariffV2 } from '@/lib/tesla-client';
import { layoutTimeline } from '@/features/rate-plans/domain/tariff-estimates';
import { urdbRateToSeasons } from '@/features/rate-plans/domain/urdb/convert';
import {
  anchorStart,
  newerRevision,
  pickTeslaMatch,
  referenceSpans,
  walkSupersedes,
  type RevisionSpan,
} from '@/features/rate-plans/domain/urdb/match';
import { resolveUtility } from '@/lib/urdb/utility-lookup';
import { deriveRatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import type { UrdbRate } from '@/lib/urdb/types';
import type { TariffSeasonInput } from '@/features/rate-plans/contracts/tariff-contract';
import { type UrdbApi } from './memoised-api';
import { monthlyUsage } from './monthly-usage';
import { MAX_REVISIONS, followedFixedRevisions, ownerPlanMatchesUtility, referenceDesiredSpans } from './revisions';

type Snapshot = { site: { id: string; utility: string | null; grid_utility: string | null; timezone: string; rate_country: string | null; history_start: string | null; tariff_content: TariffV2 | null; site_name: string | null }; utility: SiteUtilityRow | undefined; spans: Awaited<ReturnType<typeof loadExistingSpans>>; tariffs: Tariff[]; allTariffs: Tariff[]; sources: Array<{ tariff_id: number; role: string; urdb_label: string | null; content_hash: string | null }> };
type Anchor = { tariffId: number; startDate: string; startSource: string; label: string | null; newer: UrdbRate | null };
type Converted = { span: RevisionSpan; seasons: TariffSeasonInput[]; name: string; role: 'estimated_actual' | 'estimated_reference' };
type PlanBackfill = { tariffId: number; name: string | null; code: string | null };
export type Preview = { planBackfill: PlanBackfill | null; matchOutcomes: Array<'matched' | 'no_match' | 'unconvertible' | 'no_utility'>; fallbackTariffIds: number[]; ownerPicked: boolean; status: SiteUtilityStatus; utilityName: string | null; anchors: Anchor[]; actual: Converted[]; reference: Converted[]; changed: Array<{ from: string; to: string | null }> };

async function snapshot(siteId: string): Promise<Snapshot> {
  const site = (await pool.query<Snapshot['site']>(`SELECT s.id, s.utility, s.json ->> 'utility' AS grid_utility, COALESCE(s.timezone, 'UTC') AS timezone, s.rate_country, s.json -> 'tariff_content_v2' AS tariff_content, s.json ->> 'site_name' AS site_name, (SELECT min(day_start AT TIME ZONE COALESCE(s.timezone, 'UTC'))::date::text FROM "EnergyDayArchive" WHERE site_id = s.id) AS history_start FROM "Site" s WHERE s.id = $1`, [siteId])).rows[0];
  if (!site) throw new Error('Site not found');
  // pg returns date columns as Date objects, so read the reference day as text under its own alias.
  const utilityRow = (await pool.query<SiteUtilityRow & { urdb_reference_from_text: string | null }>('SELECT *, urdb_reference_from::text AS urdb_reference_from_text FROM "SiteUtility" WHERE site_id = $1', [siteId])).rows[0];
  const utility: SiteUtilityRow | undefined = utilityRow && { ...utilityRow, urdb_reference_from: utilityRow.urdb_reference_from_text };
  const connection = await pool.connect();
  try {
    const spans = await loadExistingSpans(connection, siteId);
    const versions = (await connection.query<{ id: number; updated: Date }>(`SELECT id, updated AT TIME ZONE 'UTC' AS updated FROM "Tariff" WHERE site_id = $1 AND source = 'tesla' ORDER BY updated, id`, [siteId])).rows;
    const ids = versions.map(row => Number(row.id));
    const map = await hydrateTariffs(connection, [...new Set([...ids, ...spans.map(span => span.tariffId)])]);
    const sources = (await connection.query<Snapshot['sources'][number]>(`SELECT u.tariff_id, u.role, u.urdb_label, t.content_hash FROM "TariffUrdbSource" u JOIN "Tariff" t ON t.id = u.tariff_id WHERE u.site_id = $1`, [siteId])).rows;
    return { site, utility, spans, tariffs: versions.flatMap(version => { const tariff = map.get(Number(version.id)); return tariff ? [{ ...tariff, updated: version.updated }] : []; }), allTariffs: [...map.values()], sources };
  } finally { connection.release(); }
}
// Rows stored before content hashes existed hash their hydrated graph; nulls there are absent fields in a parse.
function storedTariffHash(tariff: Tariff): string {
  return tariff.content_hash ?? tariffContentHash(JSON.parse(JSON.stringify({ name: tariff.name, seasons: tariff.seasons ?? [] }, (_key, value) => value === null ? undefined : value)) as ParsedTariff);
}
// Tesla's plan name and code exist only for the current plan in Site.json, so fill them on the
// latest Tesla version when it is that plan (versions synced before the columns existed have none).
function planBackfillFor(latest: Tariff | undefined, site: Snapshot['site']): PlanBackfill | null {
  const content = site.tariff_content;
  if (!latest || latest.plan_name != null || latest.plan_code != null || !content || (!content.name && !content.code)) return null;
  let parsedHash: string;
  try { parsedHash = tariffContentHash(parseTariffContent(content, site.site_name ?? 'Utility Tariff')); } catch { return null; }
  return storedTariffHash(latest) === parsedHash ? { tariffId: latest.id, name: content.name ?? null, code: content.code ?? null } : null;
}

async function buildPreview(snapshotData: Snapshot, api: UrdbApi, now: Date): Promise<Preview> {
  const { site, utility, spans, allTariffs, sources } = snapshotData;
  const fallbackHash = tariffContentHash(buildDefaultTariff('Default Rate'));
  const fallbackTariffIds = snapshotData.tariffs.filter(tariff => tariff.content_hash === fallbackHash).map(tariff => tariff.id);
  const unfilled = snapshotData.tariffs.filter(tariff => tariff.content_hash !== fallbackHash);
  const planBackfill = planBackfillFor(unfilled.at(-1), site);
  const tariffs = planBackfill ? unfilled.map(tariff => tariff.id === planBackfill.tariffId ? { ...tariff, plan_name: planBackfill.name, plan_code: planBackfill.code } : tariff) : unfilled;
  const empty = (status: SiteUtilityStatus, utilityName: string | null): Preview => ({ planBackfill, status, utilityName, anchors: [], actual: [], reference: [], changed: [], fallbackTariffIds, ownerPicked: false, matchOutcomes: tariffs.map(() => 'no_utility') });
  if (utility?.choice === 'skipped' || deriveRatePlanEligibility(site.rate_country) !== 'us') {
    return { ...empty('ready', null), changed: layoutTimeline(spans, [], []).changed };
  }
  const names = await api.utilityNames(); checkIoDeadline();
  const utilityName = utility?.choice === 'owner' ? utility.urdb_utility : resolveUtility(site.utility, names, site.grid_utility);
  if (!utilityName) return empty('needs_utility', null);
  const today = siteLocalDateString(now, site.timezone);
  let inEffectToday: Promise<UrdbRate[]> | undefined;
  const ratesToday = () => (inEffectToday ??= api.ratesEffectiveOn(utilityName, today, site.timezone));
  const matches: Array<UrdbRate | null> = [];
  const anchors: Anchor[] = [];
  // Earlier versions can own no span (the historic backfill spanned only the current version, and
  // owner plans can replace a version entirely). They still price days, so match them all, and treat
  // the first version that owns a span as the first version.
  const firstSpanned = tariffs.findIndex(tariff => spans.some(span => span.tariffId === tariff.id));
  for (const [index, tariff] of tariffs.entries()) {
    const firstSeen = siteLocalDateString(new Date(tariff.updated), site.timezone);
    const matched = pickTeslaMatch(tariff, await api.ratesEffectiveOn(utilityName, firstSeen, site.timezone));
    matches.push(matched);
    const ownedSpan = spans.find(span => span.tariffId === tariff.id);
    if (!ownedSpan) continue;
    const anchor = anchorStart({ matched, firstSeen, isFirstVersion: index === firstSpanned, currentSpanStart: ownedSpan.effectiveFrom, ownerDated: isProtectedSpan(ownedSpan), timeZone: site.timezone });
    if (anchor) anchors.push({ tariffId: tariff.id, ...anchor, label: matched?.label ?? null, newer: null });
  }
  if (matches.at(-1)) {
    const latest = matches.at(-1) as UrdbRate;
    const newer = await newerRevision(latest, await ratesToday(), api.rateByLabel);
    const anchor = anchors.find(item => item.tariffId === tariffs.at(-1)?.id);
    if (anchor) anchor.newer = newer;
  }
  const startIndex = matches.findIndex(Boolean);
  let start = startIndex >= 0 ? matches[startIndex] : null;
  // Owner plans added after a pick only take their own days: layout keeps them and the picked
  // chain still fills the rest, so the pick applies whether or not manual plans exist.
  if (!tariffs.length && utility?.urdb_plan_label) {
    const [selected, inEffect] = await Promise.all([api.rateByLabel(utility.urdb_plan_label), ratesToday()]);
    if (ownerPlanMatchesUtility(selected, utilityName, inEffect)) start = selected;
  }
  // Keep the matched revision itself open-ended: the Tesla span cannot always move back to its start
  // (owner-dated, or a manual plan in between), and layout gives Tesla and manual spans precedence.
  let actualSpans = start ? await walkSupersedes(start, api.rateByLabel, { endBefore: null, maxSteps: MAX_REVISIONS, timeZone: site.timezone }) : [];
  if (site.history_start) actualSpans = actualSpans.filter(span => span.effectiveTo === null || span.effectiveTo >= site.history_start!).map(span => ({ ...span, effectiveFrom: span.effectiveFrom < site.history_start! ? site.history_start! : span.effectiveFrom }));
  const defaults = referenceSpans(await api.defaultRates(utilityName), site.timezone).slice(-MAX_REVISIONS);
  // Follow the owner's chosen fixed plan through the revisions that replaced it, like the Tesla plan chain.
  // The followed range stays uncovered when the plan cannot be fetched: never lay the defaults over the owner's choice.
  let followed: RevisionSpan[] = [];
  if (utility?.urdb_reference_label && utility.urdb_reference_from) {
    const chosen = await api.rateByLabel(utility.urdb_reference_label);
    if (chosen) followed = await followedFixedRevisions(chosen, await ratesToday(), api.rateByLabel, site.timezone);
  }
  const usage = await monthlyUsage(site.id, site.timezone, now);
  function convert(span: RevisionSpan, role: Converted['role'], sell: number): Converted | null {
    const result = urdbRateToSeasons(span.rate, { medianMonthlyKwh: usage, fallbackSellRate: sell });
    if (!result.ok) return null;
    try { validateTariffPlanInput({ name: result.name, effectiveFrom: '2020-01-01', effectiveTo: null, seasons: result.seasons }, today); }
    catch { return null; }
    return { span, role, name: result.name, seasons: result.seasons };
  }
  // Stop at an unconvertible revision so the chain does not imply prices beyond it.
  const actual: Converted[] = [];
  for (const span of [...actualSpans].reverse()) { const value = convert(span, 'estimated_actual', averageSell(tariffs[startIndex] ?? tariffs[0])); if (!value) break; actual.unshift(value); }
  const sellRates = new Map(allTariffs.map(tariff => [tariff.id, averageSell(tariff)]));
  const desired = actual.map((value, index) => {
    const parsed = compileSeasonsToParsedTariff(value.name, value.seasons);
    const hash = tariffContentHash(parsed);
    const previous = sources.find(source => source.role === value.role && source.urdb_label === value.span.rate.label && source.content_hash === hash);
    const tariffId = previous ? Number(previous.tariff_id) : -1 - index;
    sellRates.set(tariffId, averageSell(parsed));
    return { tariffId, effectiveFrom: value.span.effectiveFrom, effectiveTo: value.span.effectiveTo };
  });
  const ownerPicked = !tariffs.length && !!start && !!utility?.urdb_plan_label;
  const previewSpans = ownerPicked ? spans.flatMap(row => {
    if (row.source !== 'tesla' || isProtectedSpan(row) || !fallbackTariffIds.includes(row.tariffId)) return [row];
    let parts = [{ from: row.effectiveFrom, to: row.effectiveTo }];
    for (const estimate of actual) parts = parts.flatMap(part => {
      const startDate = estimate.span.effectiveFrom;
      const finish = estimate.span.effectiveTo;
      if ((part.to !== null && part.to < startDate) || (finish !== null && finish < part.from)) return [part];
      const remaining: typeof parts = [];
      if (part.from < startDate) remaining.push({ from: part.from, to: addCalendarDays(startDate, -1) });
      if (finish !== null && (part.to === null || part.to > finish)) remaining.push({ from: addCalendarDays(finish, 1), to: part.to });
      return remaining;
    });
    return parts.map((part, index) => ({ ...row, id: row.id * 1000 + index, effectiveFrom: part.from, effectiveTo: part.to }));
  }) : spans;
  const layout = layoutTimeline(previewSpans, anchors, desired);
  const projected = [
    ...previewSpans.filter(row => !layout.deleteIds.includes(row.id)).map(row => ({ ...row, periodId: row.id })),
    ...layout.inserts.map((row, index) => ({ ...row, periodId: -1 - index })),
  ];
  const referenceSellRate = (span: RevisionSpan) => actualSellRateForDate(projected, sellRates, span.effectiveFrom) ?? 0;
  const followedFrom = utility?.urdb_reference_label ? utility.urdb_reference_from : null;
  const referencePlan = referenceDesiredSpans(defaults, followed, followedFrom, (before, after) => {
    const beforeSell = referenceSellRate(before);
    const afterSell = referenceSellRate(after);
    if (beforeSell === afterSell) return true;
    const beforePlan = convert(before, 'estimated_reference', beforeSell);
    const afterPlan = convert(after, 'estimated_reference', afterSell);
    return beforePlan !== null && afterPlan !== null && JSON.stringify(beforePlan.seasons) === JSON.stringify(afterPlan.seasons);
  });
  const reference = referencePlan.flatMap(span => {
    const result = convert(span, 'estimated_reference', referenceSellRate(span));
    return result ? [result] : [];
  });
  const changed = layout.changed;
  const status = !tariffs.length && !spans.some(span => isProtectedSpan(span)) && !start ? 'needs_plan' : 'ready';
  const matchOutcomes = matches.map((match, index) => !match ? 'no_match' as const : convert({ rate: match, effectiveFrom: today, effectiveTo: null }, 'estimated_actual', averageSell(tariffs[index])) ? 'matched' as const : 'unconvertible' as const);
  return { planBackfill, status, utilityName, anchors, actual, reference, changed, fallbackTariffIds, ownerPicked, matchOutcomes };
}
export async function previewUrdbEstimatesForSite(siteId: string, api: UrdbApi, now: Date): Promise<Preview> {
  return buildPreview(await snapshot(siteId), api, now);
}
