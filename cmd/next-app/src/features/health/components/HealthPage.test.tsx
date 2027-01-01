// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import HealthPage from './HealthPage';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('offers retry for invalid responses and displays public 503 reports', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(Response.json({ status: 'error' }, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    render(<HealthPage />);
    await screen.findByText('Failed to load health check');
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('Overall Status');
    expect(screen.getAllByText('error').length).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledTimes(2);
});

it('aborts a pending refresh when leaving the page', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ status: 'ok' }))
        .mockReturnValueOnce(new Promise(() => {}));
    vi.stubGlobal('fetch', fetch);
    const view = render(<HealthPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    view.unmount();
    expect(fetch.mock.calls[1][1].signal.aborted).toBe(true);
});
