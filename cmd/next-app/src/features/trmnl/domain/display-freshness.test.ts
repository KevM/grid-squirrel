import { expect, it } from 'vitest';
import { displayFreshness, liveCache } from './display-freshness';

const minute = 60_000;
const now = Date.UTC(2026, 10, 1, 7);

it('decides delay before rounding the response header', () => {
    const boundary = now - 60 * minute;
    expect(displayFreshness(new Date(boundary), [], now).delayed).toBe(true);
    expect(displayFreshness(new Date(boundary + 1), [], now)).toMatchObject({ delayed: false, ageMinutes: '60.0' });
});

it('uses the newest observed energy interval even when the latest lookup is in the future', () => {
    const rows = [now - minute, now + minute, now - 2 * minute].map(ms => ({ timestamp: new Date(ms) }));
    expect(displayFreshness(new Date(now + 1), rows, now)).toEqual({
        reading: new Date(now - minute), ageMinutes: '1.0', delayed: false,
    });
    expect(displayFreshness(undefined, [], now)).toEqual({ reading: undefined, ageMinutes: 'none', delayed: true });
});

it('excludes future and expired live samples without discarding their refresh time', () => {
    const status = { percentage_charged: 0 };
    for (const at of [now + 1, now - 16 * minute]) {
        expect(liveCache(status, String(at), now)).toEqual({ lastLiveRefreshAt: at, liveStatus: undefined });
    }
    expect(liveCache(status, now - 16 * minute + 1, now).liveStatus).toBe(status);
});
