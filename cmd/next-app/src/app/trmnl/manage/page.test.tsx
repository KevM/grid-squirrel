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
