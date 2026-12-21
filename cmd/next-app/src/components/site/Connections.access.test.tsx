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
