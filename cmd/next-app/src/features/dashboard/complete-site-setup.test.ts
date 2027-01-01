import { afterEach, expect, it, vi } from 'vitest';
import { updateBillingStartDay } from '@/features/settings/actions/site-preferences';
import { completeSiteSetup } from './complete-site-setup';

vi.mock('@/features/settings/actions/site-preferences', () => ({ updateBillingStartDay: vi.fn() }));
afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const place = { latitude: 40, longitude: -90, source: 'searched', label: 'Private label' } as const;

it('saves billing and the selected coordinates before starting history', async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', send);
    await completeSiteSetup('home 1', 15, { ...place, countryCode: 'US' });
    expect(updateBillingStartDay).toHaveBeenCalledBefore(send);
    expect(Object.fromEntries(vi.mocked(updateBillingStartDay).mock.calls[0][0])).toEqual({
        siteId: 'home 1', billingStartDay: '15',
    });
    expect(send).toHaveBeenNthCalledWith(1, '/api/site/home%201/solar-layout/location', {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ latitude: 40, longitude: -90, source: 'searched', countryCode: 'US' }),
    });
    expect(send).toHaveBeenNthCalledWith(2, '/api/site/home%201/onboarding/restart', {
        method: 'POST', credentials: 'include',
    });
});

it('does not restart history after a failed location write', async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 400 }));
    vi.stubGlobal('fetch', send);
    await expect(completeSiteSetup('home', 1, place)).rejects.toThrow('Could not save location.');
    expect(send).toHaveBeenCalledTimes(1);
});

it('skips location when none was chosen and reports a failed restart', async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', send);
    await expect(completeSiteSetup('home', 1, null)).rejects.toThrow('Could not start history loading.');
    expect(send).toHaveBeenCalledTimes(1);
});
