// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { controls, type Control, type ControlSnapshot } from '@/lib/emergency-control-types';
import AdminPage from './page';

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: async () => null }));
vi.mock('@/lib/auth-checks', () => ({ isUserAdmin: async () => true }));

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function snapshot(revision: number, control: Control, paused: boolean): Response {
    const state = {
        revision, starts_paused: false, tariff_paused: false, registration_paused: false,
        ai_paused: false, billing_paused: false, trmnl_paused: false, calendars_paused: false,
    };
    state[control] = paused;
    return Response.json({
        state,
        history: [{ control, paused, actor: 'Test admin', changed_at: '2026-12-20T00:00:00Z' }],
    } satisfies ControlSnapshot);
}

const endpoint = '/api/admin/emergency-controls';

it.each(Object.keys(controls) as Control[])('confirms and refreshes each revision for %s', async control => {
    const [name, scope] = controls[control];
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    const request = vi.fn()
        .mockResolvedValueOnce(snapshot(10, control, false))
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(snapshot(11, control, true))
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(snapshot(12, control, false));
    vi.stubGlobal('fetch', request);
    render(await AdminPage());
    const pause = await screen.findByRole('button', { name: 'Pause ' + name });
    fireEvent.click(pause);
    expect(confirm.mock.calls[0][0]).toContain(window.location.host);
    expect(confirm.mock.calls[0][0]).toContain(scope);
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(pause);
    const resume = await screen.findByRole('button', { name: 'Resume ' + name });
    expect(screen.getAllByRole('button', { name: /^Resume / })).toHaveLength(1);
    expect(screen.getByText(/Paused · Test admin/).textContent).toContain(name);
    fireEvent.click(resume);
    await screen.findByText(name + ' resumed.');
    expect(screen.getByText(/Resumed · Test admin/).textContent).toContain(name);
    expect(screen.queryByRole('button', { name: /^Resume / })).toBeNull();
    expect(request).toHaveBeenCalledTimes(5);
    for (const index of [0, 2, 4]) {
        expect(request.mock.calls[index]).toEqual([endpoint, expect.objectContaining({ cache: 'no-store' })]);
    }
    for (const index of [1, 3]) {
        const [url, options] = request.mock.calls[index];
        expect([url, options.method]).toEqual([endpoint, 'POST']);
        expect(JSON.parse(options.body)).toEqual({ control, paused: index === 1, revision: index === 1 ? 10 : 11 });
    }
});

it('shows a concurrent edit without replaying the stale request and hides controls on access loss', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const request = vi.fn()
        .mockResolvedValueOnce(snapshot(3, 'ai_paused', false))
        .mockResolvedValueOnce(new Response(null, { status: 409 }))
        .mockResolvedValueOnce(snapshot(4, 'billing_paused', true))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', request);
    render(await AdminPage());
    fireEvent.click(await screen.findByRole('button', { name: 'Pause AI apps' }));
    await screen.findByText(/Settings changed/);
    expect(screen.getByRole('button', { name: 'Resume Billing integrations' })).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh settings' }));
    await screen.findByText(/Couldn’t check/);
    expect(screen.queryByRole('button', { name: /^(Pause|Resume) / })).toBeNull();
    expect(screen.queryByText('Recent changes')).toBeNull();
});
