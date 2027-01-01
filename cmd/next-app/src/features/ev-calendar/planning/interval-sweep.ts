/**
 * Reuse the expired prefix across chronological queries. Stop at the first
 * future interval only if starts are ordered. Preserve input order so the
 * first matching forecast still wins when intervals overlap.
 */
export function intervalSweep<T>(
    rows: readonly T[],
    startOf: (row: T) => number,
    endOf: (row: T) => number,
) {
    const ordered = rows.every((row, i) => i === 0 || startOf(rows[i - 1]) <= startOf(row));
    let first = 0;
    let previous = -Infinity;
    return function* overlapping(start: number, end: number): Generator<T> {
        if (start < previous) first = 0;
        previous = start;
        while (first < rows.length && endOf(rows[first]) <= start) first++;
        for (let i = first; i < rows.length; i++) {
            const row = rows[i];
            if (ordered && startOf(row) >= end) break;
            if (startOf(row) < end && endOf(row) > start) yield row;
        }
    };
}
