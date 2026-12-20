// Counts are cumulative unique provider acceptances for the UTC day and month
// containing asOfMs. A snapshot replaces the previous one, even after a retry.
type Counts = { day: number; month: number };
export type SharedUsage = { asOfMs: number } & (
    | { source: 'provider'; total: Counts }
    | { source: 'split'; production: Counts; beta: Counts; other: Counts }
);

const MAX_AGE_MS = 15 * 60_000;

function valid(counts: Counts): boolean {
    return Number.isSafeInteger(counts?.day) && Number.isSafeInteger(counts?.month)
        && counts.day >= 0 && counts.month >= counts.day;
}

function assess(used: number, limit: number) {
    const remaining = Math.max(0, limit - used);
    const status = used >= limit ? 'exhausted' : used >= limit * 0.8 ? 'warning' : 'ok';
    return { used, remaining, status } as const;
}

/** Advisory only. Missing coverage must never look like unused capacity. */
export function sharedQuota(usage: SharedUsage | null | undefined, now: Date) {
    const unknown = { status: 'unknown', warn: true } as const;
    if (!usage || !Number.isSafeInteger(usage.asOfMs)) return unknown;
    const age = now.getTime() - usage.asOfMs;
    if (!Number.isSafeInteger(age) || age < 0 || age > MAX_AGE_MS
        || Math.floor(usage.asOfMs / 86_400_000) !== Math.floor(now.getTime() / 86_400_000)) {
        return unknown;
    }

    let total: Counts;
    if (usage.source === 'provider') {
        total = usage.total;
    } else if (usage.source === 'split') {
        const { production, beta, other } = usage;
        if (!valid(production) || !valid(beta) || !valid(other)) return unknown;
        total = {
            day: production.day + beta.day + other.day,
            month: production.month + beta.month + other.month,
        };
    } else {
        return unknown;
    }
    if (!valid(total)) return unknown;

    const day = assess(total.day, 100);
    const month = assess(total.month, 3000);
    const warn = day.status !== 'ok' || month.status !== 'ok';
    return { status: 'known', warn, day, month } as const;
}
