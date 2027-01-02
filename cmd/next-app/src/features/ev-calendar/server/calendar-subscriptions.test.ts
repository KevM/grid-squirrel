import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { CalendarSubscriptions } from './calendar-subscriptions';

it('only selects private connection fields for sync', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const feeds = new CalendarSubscriptions({ query } as unknown as Pool, 'member');
    await feeds.listSubscriptions('home');
    await feeds.forecastSubscriptions('home', 'member');
    await feeds.listSubscriptionsForSync('home');
    const calls = query.mock.calls;
    expect(calls).toHaveLength(3);
    for (const [sql, params] of calls) {
        expect(params).toEqual(['home', 'member']);
        expect(sql).toContain('matched_tags');
    }
    for (const field of ['encrypted_url', 'etag', 'last_modified', 'created_by_email']) {
        expect(calls[0][0]).not.toContain(field);
        expect(calls[1][0]).not.toContain(field);
        expect(calls[2][0]).toContain(field);
    }
});

it('retains a hidden household signal without exposing any feed', async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: null }] }).mockResolvedValueOnce({ rows: [] });
    const feeds = new CalendarSubscriptions({ query } as unknown as Pool);
    expect(await feeds.forecastSubscriptions('home')).toEqual({ hasCalendars: true, visible: [] });
    expect(await feeds.forecastSubscriptions('home')).toEqual({ hasCalendars: false, visible: [] });
    expect(query.mock.calls[0][1]).toEqual(['home', null]);
});
