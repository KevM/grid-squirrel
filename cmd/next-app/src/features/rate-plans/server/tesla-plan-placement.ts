import { spanContainsDate } from '../domain/period-dates';
import type { PoolClient } from 'pg';
import { logEvent } from '@/lib/observability';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import { computeSpanMutations, isProtectedSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { applySpanMutationPlan, loadExistingSpans } from './tariff-period-store';
import { insertTariffSelectionOnClient } from './tariff-selection-store';
import type { HistoryRange } from '../domain/affected-history';

/** The site-local date of the earliest archived day, or `today` when there is none (or it is later). */
async function firstArchivedDay(client: PoolClient, siteId: string, timeZone: string, today: string): Promise<string> {
  const { rows } = await client.query<{ first_day: string | null }>(
    `SELECT (MIN(day_start) AT TIME ZONE $2)::date::text AS first_day FROM "EnergyDayArchive" WHERE site_id = $1`,
    [siteId, timeZone]
  );
  const first = rows[0]?.first_day ?? null;
  return first !== null && first < today ? first : today;
}

// A new version is always retained. Only unprotected dates may switch automatically.
export async function placeTeslaPlan(
  client: PoolClient, siteId: string, newTariffId: number, newHash: string, siteTz: string,
): Promise<{ today: string; range: HistoryRange | null }> {
  const today = siteLocalDateString(new Date(), siteTz);
  const spans = await loadExistingSpans(client, siteId);
  const coveringToday = spans.find(s => spanContainsDate(s.effectiveFrom, s.effectiveTo, today));

  if (coveringToday && isProtectedSpan(coveringToday)) {
    logEvent('info', 'tariff.tesla_sync.divergence_detected', {
      latestTariffId: newTariffId,
      activeManualTariffId: coveringToday.tariffId,
      contentHashChanged: true,
    });
    return { today, range: null };
  }

  // A site's first plan covers the history already archived, as the historic-tariffs migration
  // did for first plans; the URDB anchor then labels that start `history_start`.
  const effectiveFrom = spans.length === 0 ? await firstArchivedDay(client, siteId, siteTz, today) : today;
  const nextProtected = spans.find(s => isProtectedSpan(s) && s.effectiveFrom > effectiveFrom);
  const effectiveTo = nextProtected ? addCalendarDays(nextProtected.effectiveFrom, -1) : null;
  const selectionId = await insertTariffSelectionOnClient(client, {
    siteId,
    scope: 'actual',
    tariffId: newTariffId,
    effectiveFrom,
    effectiveTo,
    source: 'tesla',
    choiceKind: 'automatic',
    candidateKind: 'tesla_sync',
    selectedByUserId: null,
    exportRateProvenance: 'tesla',
    selectedContentHash: newHash,
  });
  await applySpanMutationPlan(client, siteId, computeSpanMutations(spans, {
    tariffId: newTariffId,
    source: 'tesla',
    effectiveFrom,
    effectiveTo,
    updatedByUserId: null,
    ...(selectionId !== null ? { selectionId, choiceKind: 'automatic' as const } : {}),
  }));
  // Today's samples may already be priced under the previous plan, and when the new span is
  // now the earliest it also reprices the days before it. The cron runner picks the job up.
  return { today, range: { fromDate: effectiveFrom, toDate: effectiveTo } };
}
