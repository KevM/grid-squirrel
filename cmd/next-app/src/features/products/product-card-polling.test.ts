import { describe, expect, it, vi } from 'vitest';
import { createProductPoller } from './product-card-polling';

import type { MobileLivePowerContract } from '@/lib/mobile-dashboard-contract';

const card: MobileLivePowerContract = {
    version: 1,
    siteID: '111',
    live: { solarPower: 1, loadPower: 2, batteryPower: 3, gridPower: 4 },
    stateOfCharge: 50,
    sources: { liveStatusAt: '2026-12-02T12:00:00.000Z', stateOfChargeAt: '2026-12-02T12:00:00.000Z' },
};

const home = { type: 'energy', id: '111', name: 'Home', currentTariff: 'Unknown' } as const;

describe('createProductPoller', () => {
    it('only requests cached readings for linked homes', async () => {
        const fetchCard = vi.fn(async () => card);
        const onData = vi.fn();
        const { signal } = new AbortController();
        const poll = createProductPoller([
            home,
            { type: 'vehicle', id: '222', name: 'Car', vin: 'VIN' },
            { ...home, id: 'undefined' },
        ], signal, onData, fetchCard);
        await poll();
        expect(fetchCard).toHaveBeenCalledTimes(1);
        expect(fetchCard).toHaveBeenCalledWith('111', { cached: true, signal });
        expect(onData).toHaveBeenCalledWith(home, card);
    });

    it('discards late answers and stops issuing requests after cancellation', async () => {
        const controller = new AbortController();
        const onData = vi.fn();
        const fetchCard = vi.fn(async () => { controller.abort(); return card; });
        const poll = createProductPoller([home], controller.signal, onData, fetchCard);
        await poll();
        await poll();
        expect(fetchCard).toHaveBeenCalledTimes(1);
        expect(onData).not.toHaveBeenCalled();
    });

    it('retries a failed site without overlapping a slow neighbor', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const slow = Promise.withResolvers<MobileLivePowerContract>();
        const other = { ...home, id: '222' };
        const fetchCard = vi.fn<typeof import('@/features/site-state/site-live-data-client').fetchSitePower>()
            .mockReturnValueOnce(slow.promise)
            .mockRejectedValueOnce(new Error('500'))
            .mockResolvedValueOnce({ ...card, siteID: other.id });
        const onData = vi.fn();
        const poll = createProductPoller([home, other], new AbortController().signal, onData, fetchCard);
        const first = poll();
        await Promise.resolve();
        await poll();
        expect(fetchCard.mock.calls.map(([id]) => id)).toEqual(['111', '222', '222']);
        expect(onData).toHaveBeenCalledTimes(1);
        expect(onData).toHaveBeenCalledWith(other, expect.objectContaining({ siteID: '222' }));
        slow.resolve(card);
        await first;
        expect(onData).toHaveBeenLastCalledWith(home, card);
        log.mockRestore();
    });
});
