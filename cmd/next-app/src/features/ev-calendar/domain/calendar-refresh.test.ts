import { expect, it } from 'vitest';
import { calendarRefresh } from './calendar-refresh';

const now = new Date('2026-12-08T06:01:00Z');
const feed = { lastParsedAt: '2026-12-08T05:59:00Z', lastFetchedAt: '2026-12-08T06:00:00Z' };

it('refreshes across local midnight even during the cooldown', () => {
    expect(calendarRefresh([feed], now, 'America/Chicago', {})).toBe('blocking');
    expect(calendarRefresh([feed], now, 'UTC', {})).toBe('cached');
});

it('requires a scheduler to defer a refresh at exactly five minutes', () => {
    const feeds = [{ ...feed, lastFetchedAt: '2026-12-08T05:56:00Z' }];
    const options = { allowBlockingSync: false };
    expect(calendarRefresh(feeds, now, 'UTC', options)).toBe('blocking');
    expect(calendarRefresh(feeds, now, 'UTC', { ...options, scheduleBackground: () => {} })).toBe('background');
});

it('only forces refresh for a viewer with feeds', () => {
    const options = { forceSync: true, syncIfStale: false };
    expect(calendarRefresh([], now, 'UTC', options)).toBe('cached');
    expect(calendarRefresh([feed], now, 'UTC', options)).toBe('blocking');
});
