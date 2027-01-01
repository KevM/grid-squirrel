// Count YYYY-MM-DD labels on a UTC grid so DST never changes the step size.
const DAY_MS = 86_400_000;

function parseYmdUtc(ymd: string): number {
    const [y, m, d] = ymd.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
}

/** Omit the zone only for a browser-local day. */
export function siteLocalDateString(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function addCalendarDays(ymd: string, delta: number): string {
    return new Date(parseYmdUtc(ymd) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function diffDaysYmd(fromYmd: string, untilYmd: string): number {
    return Math.round((parseYmdUtc(untilYmd) - parseYmdUtc(fromYmd)) / DAY_MS);
}
