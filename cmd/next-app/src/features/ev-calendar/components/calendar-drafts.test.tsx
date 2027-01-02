// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { EvCalendarSettings } from './EvCalendarSettings';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('keeps creation fields and the private URL out of edits and resets both drafts on a home switch', async () => {
    const subscription = { id: 'one', label: 'Work', taggedOnly: true, maxRoundTripMiles: 85 };
    const fetcher = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
        Response.json({ subscriptions: [subscription], ignoredLocations: [] }));
    vi.stubGlobal('fetch', fetcher);
    const view = render(<EvCalendarSettings siteId="a" />);
    fireEvent.click(await screen.findByText('Edit'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Family' } });
    fireEvent.change(screen.getByPlaceholderText('https:// or webcal://'), { target: { value: 'https://example.org/private' } });
    fireEvent.change(screen.getByLabelText('Calendar name'), { target: { value: 'Office' } });
    fireEvent.click(screen.getByText('Save'));
    await screen.findByText('Calendar updated.');
    expect(JSON.parse(String(fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({
        label: 'Office', taggedOnly: true, maxRoundTripMiles: 85,
    });
    expect(screen.getByDisplayValue('Family')).toBeTruthy();
    fireEvent.click(screen.getByText('Edit'));
    view.rerender(<EvCalendarSettings siteId="b" />);
    expect(screen.queryByDisplayValue('Family')).toBeNull();
    expect(screen.queryByDisplayValue('https://example.org/private')).toBeNull();
    await screen.findByText('Edit');
    expect(screen.queryByLabelText('Calendar name')).toBeNull();
});
