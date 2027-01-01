export interface AwayInterval {
    startSec: number;
    endSec: number;
}

export function overlapsAway(startSec: number, endSec: number, awayIntervals: readonly AwayInterval[]): boolean {
    return awayIntervals.some(away => away.startSec < endSec && away.endSec > startSec);
}

export const MIN_CHARGE_SECONDS = 300;

export function orderAbsences(rows: readonly AwayInterval[]): AwayInterval[] {
    return [...rows].sort((a, b) => a.startSec - b.startSec);
}

/** Absences are ordered once when availability is built. Advance through
 * overlapping trips and unpriced spans without emitting gaps between them. */
function* homeWindows(start: number, end: number, blocked: readonly AwayInterval[]): Generator<[number, number]> {
    let cursor = start;
    for (const interval of blocked) {
        if (interval.startSec >= end) break;
        if (interval.endSec <= cursor) continue;
        if (interval.startSec > cursor) yield [cursor, interval.startSec];
        cursor = Math.max(cursor, interval.endSec);
        if (cursor >= end) return;
    }
    if (cursor < end) yield [cursor, end];
}

export function maxContiguousHomeDurationSec(start: number, end: number, blocked: readonly AwayInterval[]): number {
    let longest = 0;
    for (const [from, to] of homeWindows(start, end, blocked)) longest = Math.max(longest, to - from);
    return longest;
}

export function chargeableGaps(start: number, end: number, blocked: readonly AwayInterval[]) {
    return [...homeWindows(start, end, blocked)].filter(([from, to]) => to - from >= MIN_CHARGE_SECONDS);
}
