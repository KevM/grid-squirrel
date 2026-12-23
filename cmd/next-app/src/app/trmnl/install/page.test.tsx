// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Page from './page';

vi.mock('next/navigation', () => ({
    useSearchParams: () => new URLSearchParams({ code: 'fixture' }),
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('submits the selected home once, locks both controls, and allows retry after failure', async () => {
    const first = Promise.withResolvers<Response>();
    const request = vi.fn()
        .mockResolvedValueOnce(Response.json([{ id: 'a', name: 'Lake' }, { id: 'b', name: 'Hill' }]))
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal('fetch', request);
    render(<Page />);
    const select = await screen.findByRole<HTMLSelectElement>('combobox');
    fireEvent.change(select, { target: { value: 'b' } });
    const connect = screen.getByRole('button', { name: 'Connect' });
    act(() => {
        connect.click();
        connect.click();
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toBe('/api/trmnl/setup');
    expect(JSON.parse(request.mock.calls[1][1].body).site_id).toBe('b');
    expect(select.disabled).toBe(true);
    expect(connect.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/Connecting to Hill/)).toBeTruthy();

    await act(async () => first.resolve(new Response('Unavailable', { status: 503 })));
    expect(select.disabled).toBe(false);
    expect(select.value).toBe('b');
    expect(connect.getAttribute('aria-disabled')).toBeNull();
    expect(screen.getByText(/try again/i)).toBeTruthy();

    fireEvent.click(connect);
    await screen.findByText(/setup complete/i);
    expect(request).toHaveBeenCalledTimes(3);
    expect(JSON.parse(request.mock.calls[2][1].body).site_id).toBe('b');
});

it('auto-connects a single home and permits manual retry if it fails', async () => {
    const request = vi.fn()
        .mockResolvedValueOnce(Response.json([{ id: 'a', name: 'Lake' }]))
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal('fetch', request);
    render(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }));
    await screen.findByText(/setup complete/i);
    expect(request).toHaveBeenCalledTimes(3);
});

it.each([500, 200])('shows an error for a non-list sites response (%i)', async status => {
    const request = vi.fn().mockResolvedValue(Response.json({ error: 'Unavailable' }, { status }));
    vi.stubGlobal('fetch', request);
    render(<Page />);
    await screen.findByText('Failed to load sites');
    expect(request).toHaveBeenCalledTimes(1);
});
