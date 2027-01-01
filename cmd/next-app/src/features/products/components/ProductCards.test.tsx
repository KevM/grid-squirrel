// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProductCards } from './ProductCards';

const home = { type: 'energy', id: '111', name: 'Home', currentTariff: 'Unknown' } as const;
const vehicle = { type: 'vehicle', id: 'vehicle-7', name: 'Car', vin: 'VIN1' } as const;

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('leaves vehicle-only lists offline and omits the live timestamp', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    render(<ProductCards products={[vehicle]} />);
    expect(screen.getByText('VIN1')).toBeTruthy();
    expect(screen.queryByText(/Last updated/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
});

it('separates unknown from zero and clears readings when the list changes', async () => {
    const next = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({
            live: { solarPower: 0, batteryPower: -1200, gridPower: 0, loadPower: 1200 },
            stateOfCharge: 50,
        }))
        .mockReturnValueOnce(next.promise);
    vi.stubGlobal('fetch', fetch);
    const view = render(<ProductCards products={[home]} />);
    expect(await screen.findByText('Solar: 0.0 kW')).toBeTruthy();
    expect(screen.getByText('Battery: -1.2 kW')).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/site/111/live');
    view.rerender(<ProductCards products={[{ ...home, id: '222' }]} />);
    expect(screen.getByText('Solar: -- kW')).toBeTruthy();
    expect(screen.getByText('Charge: --')).toBeTruthy();
    view.rerender(<ProductCards products={[vehicle]} />);
    expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { next.resolve(Response.json({ live: {}, stateOfCharge: 70 })); });
    expect(screen.queryByText(/Last updated/)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
});
