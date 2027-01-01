// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Connections } from './Connections';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('shows other members’ connections without management actions and denies a fresh visit after removal', async () => {
    const request = vi.fn()
        .mockResolvedValueOnce(Response.json({ grants: [], shared: ['Household planner'] }))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', request);
    const visit = render(<Connections siteId="shared home" />);
    await screen.findByText('Connected by other members · Household planner');
    expect(screen.queryByRole('button', { name: /^(Disconnect|Revoke)/ })).toBeNull();
    visit.unmount();

    render(<Connections siteId="shared home" />);
    await screen.findByText('Couldn’t load connections.');
    expect(screen.queryByText(/Household planner/)).toBeNull();
    expect(request.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/oauth/grants?siteId=shared%20home'));
});

it('keeps billing help inside token setup and separate from AI assistants', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ grants: [], shared: ['Calendar'] })));
    render(<Connections siteId="home" />);
    await screen.findByText('Connected by other members · Calendar');
    const billing = screen.getByText('Billing Integration Tokens').closest('details');
    expect(billing?.contains(screen.getByText('How do I use an integration token?'))).toBe(true);
    expect(billing?.contains(screen.getByLabelText('Integration name'))).toBe(true);
    expect(billing?.contains(screen.getByText('AI Assistants'))).toBe(false);
});

it('drops the previous home’s connections before the next request finishes', async () => {
    vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce(Response.json({ grants: [], shared: ['First home app'] }))
        .mockReturnValueOnce(new Promise(() => {})));
    const view = render(<Connections siteId="first" />);
    await screen.findByText(/First home app/);
    view.rerender(<Connections siteId="second" />);
    expect(screen.queryByText(/First home app/)).toBeNull();
    expect(screen.getByText(/Loading connections/)).toBeTruthy();
});
