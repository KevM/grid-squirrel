// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScreenPreview } from './ScreenPreview';

vi.mock('./TrmnlLivePreview', () => ({
    TrmnlLivePreview: ({ previewHtml, previewError }: { previewHtml: string; previewError: string }) =>
        <div>{previewHtml || previewError}</div>,
}));

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

it('clears a previous home immediately and ignores late responses after cancellation', async () => {
    const late = Promise.withResolvers<Response>();
    const fetch = vi.fn<typeof globalThis.fetch>()
        .mockResolvedValueOnce(Response.json({ markup: 'first' }))
        .mockReturnValueOnce(late.promise)
        .mockResolvedValueOnce(Response.json({ markup: 'last' }));
    vi.stubGlobal('fetch', fetch);
    const view = render(<ScreenPreview siteId="a" scale={1} />);
    await screen.findByText('first');
    expect(fetch.mock.calls[0][0]).toBe('/api/trmnl/markup?site_id=a');
    view.rerender(<ScreenPreview siteId="b" scale={1} />);
    expect(screen.queryByText('first')).toBeNull();
    view.rerender(<ScreenPreview siteId="c" scale={1} />);
    await screen.findByText('last');
    expect(fetch.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { late.resolve(Response.json({ markup: 'late' })); });
    expect(screen.getByText('last')).toBeTruthy();
});

it('reports missing markup and skips empty site selections', async () => {
    const fetch = vi.fn(async () => Response.json({ markup: '' }));
    vi.stubGlobal('fetch', fetch);
    const view = render(<ScreenPreview siteId="" scale={1} />);
    expect(fetch).not.toHaveBeenCalled();
    view.rerender(<ScreenPreview siteId="a" scale={1} />);
    await screen.findByText('Preview response missing markup');
});
