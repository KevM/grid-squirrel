import { pool } from '@/lib/db';
import type { Tariff } from '@/lib/db-types';
import { siteLocalDateString } from '@/lib/calendar-day';
import { DAY_ATTRIBUTION_SQL, HAS_SAMPLES_SQL } from '@/lib/energy-history/day-sql';
import { isAttributionComplete, segmentsEqual, type DayAttribution } from '@/lib/energy-history/day-attribution';
import { attributionForTariffs } from '@/lib/energy-history/tariff-attribution';
import { resolveTariffsForDates } from './tariff-date-reads';

interface ArchiveMetadataScanRow {
  day_start: Date;
  day_end: Date;
  format_version: number;
  metadata_version: number;
  attribution_complete: boolean;
  attribution: DayAttribution | null;
}

// Advance over every scanned day, even if no payload needs rewriting.
export async function scanReattributionChunk({
  siteId, timezone, fromDate, toDate, cursorDayStart, chunkDays,
}: {
  siteId: string;
  timezone: string;
  fromDate: string;
  toDate: string | null;
  cursorDayStart: Date | null;
  chunkDays: number;
}) {
  const scanRes = await pool.query<ArchiveMetadataScanRow>(
    `SELECT day_start, day_end, format_version, metadata_version, attribution_complete, ${DAY_ATTRIBUTION_SQL()} AS attribution
     FROM "EnergyDayArchive"
     WHERE site_id = $1
       AND ${HAS_SAMPLES_SQL()}
       AND (day_start AT TIME ZONE $2)::date >= $3::date
       AND ($4::date IS NULL OR (day_start AT TIME ZONE $2)::date <= $4::date)
       AND ($5::timestamptz IS NULL OR day_start < $5::timestamptz)
     ORDER BY day_start DESC
     LIMIT $6`,
    [siteId, timezone, fromDate, toDate, cursorDayStart, chunkDays]
  );
  const scannedRows = scanRes.rows;

  if (!scannedRows.length) return null;

  const candidates: Array<{ dayStart: Date; dayEnd: Date; tariffs: Tariff[] }> = [];
  // Each archive row is a different day: resolve the chunk's dates together, not one by one.
  const localDates = scannedRows.map(row => siteLocalDateString(new Date(row.day_start), timezone));
  const tariffsByDate = await resolveTariffsForDates(pool, siteId, [...new Set(localDates)]);

  for (const [index, row] of scannedRows.entries()) {
    const dayStart = new Date(row.day_start);
    const dayEnd = new Date(row.day_end);
    const tariffs = tariffsByDate.get(localDates[index]) ?? [];
    if (tariffs.length === 0) continue;

    const nextAttribution = attributionForTariffs(tariffs, timezone, dayStart, dayEnd);
    const expectedComplete = isAttributionComplete(nextAttribution);
    const matches = row.format_version === 2
      && row.metadata_version === 3
      && segmentsEqual(row.attribution?.segments, nextAttribution.segments)
      && row.attribution_complete === expectedComplete;
    if (!matches) {
      candidates.push({ dayStart, dayEnd, tariffs });
    }
  }
  return {
    candidates,
    scannedDays: scannedRows.length,
    oldestInChunk: new Date(scannedRows[scannedRows.length - 1].day_start),
  };
}
