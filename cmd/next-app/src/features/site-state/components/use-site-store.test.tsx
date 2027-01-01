// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { getSiteStore, resetSiteStoresForTests } from '../site-store';
import { useSiteLiveView } from './use-site-store';

afterEach(() => {
    cleanup();
    resetSiteStoresForTests();
    vi.unstubAllGlobals();
});

it('projects a failed first read and subsequent recovery through the live header subscription', async () => {
    const power = {
        version: 1, siteID: 's1', stateOfCharge: 0,
        live: { solarPower: 1000, gridPower: -600, loadPower: 400, batteryPower: 0 },
        sources: { liveStatusAt: new Date().toISOString(), stateOfChargeAt: null },
    };
    const fetchPower = vi.fn()
        .mockResolvedValueOnce(Response.json({}, { status: 401 }))
        .mockResolvedValueOnce(Response.json(power));
    vi.stubGlobal('fetch', fetchPower);
    const store = getSiteStore('s1');
    const { result } = renderHook(() => useSiteLiveView('s1'));
    expect(result.current.status).toBe('loading');
    await act(() => store.refreshPower());
    expect(result.current.status).toBe('unavailable');
    await act(() => store.refreshPower());
    expect(result.current).toMatchObject({ status: 'ready', power });
    expect(result.current.sparklines.solar.at(-1)?.watts).toBe(1000);
    expect(fetchPower).toHaveBeenCalledTimes(2);
});
