// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Page from './page';

const params = new URLSearchParams({ code: 'fixture' });

vi.mock('next/navigation', () => ({
    useSearchParams: () => params,
}));

afterEach(() => {
    cleanup();
    params.delete('installation_callback_url');
    vi.restoreAllMocks();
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
    expect(screen.getByText(/share energy data from Hill/i)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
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

it('requires confirmation for a single home and permits manual retry if it fails', async () => {
    const request = vi.fn()
        .mockResolvedValueOnce(Response.json([{ id: 'a', name: 'Lake' }]))
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal('fetch', request);
    render(<Page />);
    const connect = await screen.findByRole('button', { name: 'Connect' });
    expect(screen.getByText(/share energy data from Lake/i)).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(connect);
    await screen.findByText(/try again/i);
    fireEvent.click(connect);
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

it.each([
    'https:trmnl.com/', 'https:/trmnl.com/', 'https:/trmnl.com/../logout',
    'javascript:void(0)', 'http://trmnl.com/plugin_settings/new', 'https://example.org/',
    'https://trmnl.com.example.org/', 'https://trmnl.com@example.org/', 'https://user@trmnl.com/',
    'https://trmnl.com:8443/', '//trmnl.com/plugin_settings/new', 'bad url', '',
])('rejects an untrusted callback before loading homes or exchanging a code (%s)', async url => {
    params.set('installation_callback_url', url);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    render(<Page />);
    expect(await screen.findByText('Invalid TRMNL link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    expect(request).not.toHaveBeenCalled();
});

it('returns to the original TRMNL callback only after confirmation and successful setup', async () => {
    const url = 'https://trmnl.com/plugin_settings/new?keyname=grid_squirrel_for_powerwall&code=a%2Bb&playlist_item_id=42';
    params.set('installation_callback_url', url);
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const request = vi.fn().mockResolvedValueOnce(Response.json([{ id: 'a', name: 'Lake' }]))
        .mockResolvedValueOnce(new Response('Unavailable', { status: 503 }))
        .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal('fetch', request);
    render(<Page />);
    const connect = await screen.findByRole('button', { name: 'Connect' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(connect); });
    expect(assign).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(connect); });
    expect(assign).toHaveBeenCalledWith(url);
});

it('preserves the nested callback through login and waits for confirmation on return', async () => {
    const callback = 'https://trmnl.com/plugin_settings/new?code=a%2Bb&playlist_item_id=42';
    params.set('installation_callback_url', callback);
    const original = window.location.href;
    const path = `/trmnl/install?${params}`;
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
        .mockResolvedValueOnce(Response.json([{ id: 'a', name: 'Lake' }]));
    vi.stubGlobal('fetch', request);
    try {
        window.history.replaceState(null, '', path);
        await act(async () => { render(<Page />); });
        const login = new URL(assign.mock.calls[0][0].toString(), window.location.origin);
        expect(login.pathname).toBe('/login');
        expect(login.searchParams.get('callback')).toBe(path);
        cleanup();
        render(<Page />);
        await screen.findByRole('button', { name: 'Connect' });
        expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/sites', '/api/sites']);
        expect(assign).toHaveBeenCalledTimes(1);
    } finally {
        window.history.replaceState(null, '', original);
    }
});
