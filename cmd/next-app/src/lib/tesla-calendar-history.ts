import type { EnergyHistoryEntry, SoeHistoryEntry } from './tesla-fleet-contract';

interface RawSoeHistoryEntry {
    timestamp?: string;
    percentage_charged?: number;
    soe?: number;
}

type HistoryKind = 'energy' | 'soe';

export function calendarRequest(kind: HistoryKind, start: Date, end: Date, period: string, timeZone: string) {
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23', timeZoneName: 'longOffset',
    });
    function timestamp(date: Date) {
        const { year, month, day, hour, minute, second, timeZoneName } = Object.fromEntries(
            formatter.formatToParts(date).map(part => [part.type, part.value]),
        );
        // Resolve each endpoint separately. A site-local day can span two UTC offsets.
        const offset = timeZoneName === 'GMT' ? '+00:00' : timeZoneName.slice(3);
        return `${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`;
    }
    const from = timestamp(start);
    const until = timestamp(end);
    const query = new URLSearchParams({ kind, start_date: from, end_date: until, period, time_zone: timeZone });
    return { path: `calendar_history?${query}`, from, until };
}

/**
 * The `time_series` of a calendar_history answer. An empty result counts as a
 * stored fact ("Tesla has no data for this day"), so only the shapes Tesla uses
 * for that are empty: `time_series: []`, and for a day with no data (observed
 * 2026-10-25) an energy answer with an empty `serial_number` and no
 * `time_series`, or an SOE `response` of "". Anything else is malformed and
 * throws, like a failed request, so it is retried instead of recorded.
 */
function calendarTimeSeries<T>(result: unknown, kind: HistoryKind): T[] {
    const response = (result as { response?: unknown } | null)?.response;
    if (response !== null && typeof response === 'object') {
        const body = response as { time_series?: unknown; serial_number?: unknown };
        if (Array.isArray(body.time_series)) return body.time_series as T[];
        if (kind === 'energy' && !('time_series' in body) && body.serial_number === '') return [];
    } else if (kind === 'soe' && response === '') {
        return [];
    }
    // The body is logged, never put in the message: isTeslaAuthError matches message substrings
    // (e.g. `invalid_grant`), and a terminal error revokes the owner (DesignDecisions.md).
    const message = `Malformed Tesla ${kind === 'energy' ? 'energy' : 'SOE'} history response`;
    console.warn(`[TeslaClient] ${message}:`, JSON.stringify(result).substring(0, 200));
    throw new Error(message);
}

export function energyHistory(result: unknown): EnergyHistoryEntry[] {
    return calendarTimeSeries<EnergyHistoryEntry>(result, 'energy');
}

export function soeHistory(result: unknown): SoeHistoryEntry[] {
    const rows = calendarTimeSeries<RawSoeHistoryEntry>(result, 'soe');

    return rows
        .map((row) => {
            const normalizedSoc = typeof row.percentage_charged === 'number'
                ? row.percentage_charged
                : row.soe;

            return {
                timestamp: row.timestamp,
                percentage_charged: normalizedSoc
            };
        })
        .filter((row): row is SoeHistoryEntry => typeof row.timestamp === 'string' && typeof row.percentage_charged === 'number');
}
