// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BatteryHoldCard } from './BatteryHoldCard';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
    useRouter: () => ({ refresh }),
    useSearchParams: () => new URLSearchParams(),
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    refresh.mockClear();
});

const home = { siteId: 'shared', soc: 65, hasTariff: true, initialNotice: null };

it.each([
    [503, 'battery_saver_starts_paused', /can’t turn on Battery Saver right now/],
    [403, 'commands_denied', /Tesla did not allow this account/],
] as const)('explains a refused start (%i) without reporting success or retrying', async (status, error, explanation) => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ error }, { status }));
    vi.stubGlobal('fetch', request);
    render(<BatteryHoldCard {...home} initialHold={null} />);
    fireEvent.click(screen.getByRole('button', { name: /^Turn On Battery Saver/ }));
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^Turn On at/ }));
    await screen.findByText(explanation);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Turn Off Battery Saver' })).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    expect(JSON.parse(request.mock.calls[0][1].body).action).toBe('park');
});

it('lets a member confirm restoration of an existing hold without a new start', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ status: 'restored' }));
    vi.stubGlobal('fetch', request);
    render(<BatteryHoldCard {...home} initialHold={{
        mode: 'auto', target_reserve: 65, original_reserve: 20,
        created_at: '2026-12-20T00:00:00Z', safety_expires_at: '2026-12-21T00:00:00Z',
    }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn Off Battery Saver' }));
    expect(screen.getByRole('dialog').textContent).toContain('reserve back to 20%');
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Turn Off' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('/api/site/shared/battery-hold', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ action: 'restore' }),
    }));
});
