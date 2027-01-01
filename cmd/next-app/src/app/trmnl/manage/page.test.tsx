// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Page from './page';

vi.mock('next/navigation', () => ({
    useSearchParams: () => new URLSearchParams({ uuid: 'display' }),
}));
vi.mock('@/features/trmnl/components/TrmnlLivePreview', () => ({ TrmnlLivePreview: () => null }));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it.each([
    [403, /open Configure/i],
    [404, /open Configure/i],
    [401, /sign in/i],
    [500, /try again/i],
] as const)('keeps edits and offers recovery after a %i save failure', async (status, guidance) => {
    const save = vi.fn()
        .mockResolvedValueOnce(Response.json({ error: 'internal-detail' }, { status }))
        .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') return save(init.body);
        if (url === '/api/sites') return Promise.resolve(Response.json([{ id: 'a', name: 'Lake' }, { id: 'b', name: 'Hill' }]));
        if (url.startsWith('/api/trmnl/markup')) return Promise.resolve(Response.json({ markup: 'preview' }));
        return Promise.resolve(Response.json({ site_id: 'a', component_screens: [] }));
    });
    render(<Page />);
    const select = await screen.findByLabelText<HTMLSelectElement>('Select Site to Display');
    fireEvent.change(select, { target: { value: 'b' } });
    const button = screen.getByRole('button', { name: 'Save Changes' });
    fireEvent.click(button);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(guidance);
    expect(alert.textContent).not.toContain('internal-detail');
    expect(select.value).toBe('b');
    fireEvent.click(button);
    await screen.findByText('Settings saved.');
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
    expect(screen.queryByRole('alert')).toBeNull();
});

it('offers recovery for an old QR after the protected read retries expire', async () => {
    vi.useFakeTimers();
    try {
        vi.stubGlobal('fetch', async (url: string) => url === '/api/sites'
            ? Response.json([{ id: 'a', name: 'Lake' }]) : new Response(null, { status: 403 }));
        render(<Page />);
        await act(async () => { await vi.runAllTimersAsync(); });
        expect(screen.getByRole('link', { name: 'Restore a display' }).getAttribute('href')).toBe('/trmnl/recover');
    } finally {
        vi.useRealTimers();
    }
});

it('refreshes only the edited preview and preserves rotation order on save', async () => {
    const previews = vi.fn<() => Promise<Response>>().mockImplementation(async () => Response.json({ markup: 'preview' }));
    const save = vi.fn<(body: BodyInit | null | undefined) => Promise<Response>>().mockResolvedValue(Response.json({ success: true }));
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') return save(init.body);
        if (url === '/api/sites') return Response.json([{ id: 'a', name: 'Lake' }]);
        if (url.startsWith('/api/trmnl/markup')) return previews();
        return Response.json({ site_id: 'a', component_screens: [{ id: 'one' }, { id: 'two' }] });
    });
    vi.useFakeTimers();
    try {
        render(<Page />);
        await act(async () => { await vi.runAllTimersAsync(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(previews).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByRole('button', { name: 'Move Screen 1 down' }));
        fireEvent.change(screen.getByLabelText('Preview size'), { target: { value: '1' } });
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(previews).toHaveBeenCalledTimes(2);
        fireEvent.click(screen.getByLabelText('Grid'));
        fireEvent.click(screen.getByLabelText('Solar'));
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(previews).toHaveBeenCalledTimes(3);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
        expect(JSON.parse(String(save.mock.calls[0][0])).component_screens).toMatchObject([
            { id: 'two', name: 'Screen 1', componentConfig: { showLiveGrid: true } },
            { id: 'one', name: 'Screen 2', componentConfig: { showLiveGrid: false, showLiveSolar: false } },
        ]);
    } finally {
        vi.useRealTimers();
    }
});

it('never marks a newer edit saved when a previous save completes', async () => {
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') return pending.promise;
        if (url === '/api/sites') return Response.json([{ id: 'a', name: 'Lake' }]);
        if (url.startsWith('/api/trmnl/markup')) return Response.json({ markup: 'preview' });
        return Response.json({ site_id: 'a', component_screens: [] });
    });
    render(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save Changes' }));
    fireEvent.click(screen.getByLabelText('Grid'));
    await act(async () => { pending.resolve(Response.json({ success: true })); });
    expect(screen.queryByText('Settings saved.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeTruthy();
});
