import { expect, it } from 'vitest';
import { captureBillBaseline, shouldRefreshBill } from './refresh-policy';

const clock = {
    nowMs: Date.parse('2026-12-02T05:59:00Z'),
    attemptedAt: null,
    visibilityRegained: false,
    hydrationWaitOver: false,
};
const state = {
    site: { timezone: 'America/Chicago' },
    tariffs: [],
    todayEtag: 'first',
    hydrated: true,
    billSummaryError: null,
    billSummary: { currentBill: { cycleEnd: '2026-12-15T06:00:00Z' } },
};

it('compares the current day and revision with the request start, ignoring an absent revision', () => {
    const baseline = captureBillBaseline(state, clock.nowMs);
    expect(shouldRefreshBill(state, baseline, clock)).toBe(false);
    expect(shouldRefreshBill({ ...state, todayEtag: null }, baseline, clock)).toBe(false);
    expect(shouldRefreshBill({ ...state, todayEtag: 'second' }, baseline, clock)).toBe(true);
    expect(shouldRefreshBill(state, baseline, { ...clock, nowMs: clock.nowMs + 60_000 })).toBe(true);
});

it('waits for hydration or timeout and throttles missing-summary retries', () => {
    const cold = { ...state, hydrated: false, billSummary: null };
    expect(shouldRefreshBill(cold, null, clock)).toBe(false);
    const ready = { ...clock, hydrationWaitOver: true };
    expect(shouldRefreshBill(cold, null, ready)).toBe(true);
    expect(shouldRefreshBill(cold, null, { ...ready, attemptedAt: clock.nowMs - 58_999 })).toBe(false);
    expect(shouldRefreshBill(cold, null, { ...ready, attemptedAt: clock.nowMs - 59_000 })).toBe(true);
});
