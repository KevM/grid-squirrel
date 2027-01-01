import { afterEach, expect, it, vi } from 'vitest';
import { quickEditCharge, requestPricing, saveJob } from './pricing-client';

afterEach(() => vi.unstubAllGlobals());

it('uses the selected job for uncached pricing and omits a missing selection', async () => {
    const fetch = vi.fn();
    const { signal } = new AbortController();
    await requestPricing('1/2', 'a&b', signal, fetch);
    await requestPricing('1/2', null, undefined, fetch);
    expect(fetch.mock.calls).toEqual([
        ['/api/site/1%2F2/smart-shift?jobId=a%26b', { signal, cache: 'no-store' }],
        ['/api/site/1%2F2/smart-shift', { cache: 'no-store' }],
    ]);
});

it('targets the collection for duplication and reorder and the resource for edit and delete', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetch);
    const id = 'x/y';
    await saveJob('a', { kind: 'duplicate', id });
    await saveJob('a', { kind: 'reorder', orderedIds: [id] });
    await saveJob('a', { kind: 'update', id, patch: { name: 'Test' } });
    await saveJob('a', { kind: 'delete', id });
    const url = '/api/site/a/jobs';
    expect(fetch.mock.calls.map(([path, init]) => [path, init.method, init.body && JSON.parse(init.body)])).toEqual([
        [url, 'POST', { duplicateFromId: id }],
        [url, 'PATCH', { orderedIds: [id] }],
        [url + '/x%2Fy', 'PATCH', { name: 'Test' }],
        [url + '/x%2Fy', 'DELETE', undefined],
    ]);
});

it('preserves server messages and the quick edit fallback for non-JSON failures', async () => {
    vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ error: 'Job missing' }, { status: 404 }))
        .mockResolvedValueOnce(new Response('offline', { status: 500 })));
    await expect(saveJob('a', { kind: 'delete', id: 'j' })).rejects.toThrow('Job missing');
    await expect(quickEditCharge('a', 'j', { current: 15 }, new AbortController().signal))
        .rejects.toThrow('Could not update car charge.');
});
