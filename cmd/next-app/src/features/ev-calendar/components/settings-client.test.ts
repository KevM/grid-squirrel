import { afterEach, expect, it, vi } from 'vitest';
import { changeSubscription, loadSettings, removeIgnored } from './settings-client';

afterEach(() => vi.unstubAllGlobals());

const fields = { label: ' Work ', maxRoundTripMiles: '105', taggedOnly: true };
const normalized = { label: 'Work', maxRoundTripMiles: 105, taggedOnly: true };

it('encodes site and subscription identifiers and only sends the feed URL on creation', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ subscriptions: [{ id: 'a/b' }] }) });
    vi.stubGlobal('fetch', fetch);
    const result = await changeSubscription('a b', { method: 'POST', fields, url: ' https://test.invalid ' });
    expect(result).toEqual([{ id: 'a/b' }]);
    await changeSubscription('a b', { method: 'PATCH', id: 'a/b', fields });
    await changeSubscription('a b', { method: 'DELETE', id: 'a/b' });
    const path = '/api/site/a%20b/ev-calendar/subscriptions';
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([path, path + '/a%2Fb', path + '/a%2Fb']);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...normalized, url: 'https://test.invalid' });
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual(normalized);
    expect(fetch.mock.calls[2][1]).toEqual({ method: 'DELETE' });
});

it('surfaces subscription errors and handles non-JSON failures', async () => {
    vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ error: 'Duplicate' }, { status: 409 }))
        .mockResolvedValueOnce(new Response('offline', { status: 500 })));
    const remove = () => changeSubscription('a', { method: 'DELETE', id: 'x' });
    await expect(remove()).rejects.toThrow('Duplicate');
    await expect(remove()).rejects.toThrow('Could not remove calendar.');
});

it('loads uncached settings with cancellation and removes places separately', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ subscriptions: [] }))
        .mockResolvedValueOnce(Response.json({ ignoredLocations: [] }));
    vi.stubGlobal('fetch', fetch);
    const { signal } = new AbortController();
    await loadSettings('a', signal);
    expect(fetch).toHaveBeenCalledWith('/api/site/a/ev-calendar/subscriptions', { signal, cache: 'no-store' });
    expect(await removeIgnored('a', 4)).toEqual([]);
    expect(fetch).toHaveBeenLastCalledWith('/api/site/a/ev-calendar/ignored-locations/4', { method: 'DELETE' });
});
