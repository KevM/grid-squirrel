import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { Importer, type planMissingWindows } from '@/lib/importer';
import { siteHistoryStart } from '@/lib/site-history-start';
import type { SiteRepo } from '@/lib/site-repo';
import type { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import type { SiteSolarLayoutRow } from '../contracts/layout';
import { historyRange, storedThrough } from '../domain/history-range';

export const FILL_BUDGET = { maxWindows: 3, maxTimeMs: 15_000 } as const;

export interface HistorySliceDeps {
  siteRepo: Pick<SiteRepo, 'getHistoryBackfillFrom' | 'repairConnection'>;
  planMissing: typeof planMissingWindows;
  createClient: typeof createTeslaClientForSite;
  ensureDataForRange?: (
    client: NonNullable<Awaited<ReturnType<typeof createTeslaClientForSite>>>,
    siteId: string,
    start: Date,
    end: Date,
  ) => Promise<{ complete: boolean; totalWindows: number }>;
}

// Advance only after a complete slice. If a later archive lookup fails, retry from
// the completed slice while keeping the previous checkpoint assessment.
export async function fillHistorySlice(
  site: NonNullable<Awaited<ReturnType<SiteRepo['getSite']>>>,
  timeZone: string,
  layout: SiteSolarLayoutRow | null,
  progress: { checkedUntil: string; oldestChecked: string; historyStart: string | null; failures: number },
  deps: HistorySliceDeps,
) {
  const siteId = site.id;
  const { checkedUntil, oldestChecked } = progress;
  if (oldestChecked <= historyRange(checkedUntil, progress.historyStart).bound) return { status: 'ready' } as const;
  const boundary = await deps.siteRepo.getHistoryBackfillFrom(siteId);
  progress.historyStart = siteHistoryStart(site.installed, boundary, timeZone).toString();
  const range = historyRange(checkedUntil, progress.historyStart);
  const fromDay = range.sliceStart(oldestChecked);
  if (fromDay >= oldestChecked) return { status: 'ready' } as const;

  const start = parseSiteLocalDateToMidnight(fromDay, timeZone);
  const end = parseSiteLocalDateToMidnight(oldestChecked, timeZone);
  const missing = await deps.planMissing(site, start, end);
  if (missing.length) {
    const connect = () => deps.createClient(siteId, { rateLimit: 'surface' });
    let client = await connect();
    if (!client && await deps.siteRepo.repairConnection(siteId)) client = await connect();
    if (!client) return { status: 'reconnect' } as const;
    const result = deps.ensureDataForRange
      ? await deps.ensureDataForRange(client, siteId, start, end)
      : await new Importer(client).ensureDataForRange(siteId, start, end, undefined, FILL_BUDGET);
    if (!result.complete) return { status: 'partial', totalWindows: result.totalWindows } as const;
  }

  progress.oldestChecked = fromDay;
  progress.failures = 0;
  // Never start a second planning pass after fetching from Tesla.
  const target = missing.length ? null : range.archiveTarget(fromDay, layout);
  if (target) {
    const gaps = await deps.planMissing(site, parseSiteLocalDateToMidnight(target, timeZone), start);
    progress.oldestChecked = storedThrough(target, fromDay, gaps, date => formatSiteDate(date, timeZone));
  }
  return { status: 'ready' } as const;
}
