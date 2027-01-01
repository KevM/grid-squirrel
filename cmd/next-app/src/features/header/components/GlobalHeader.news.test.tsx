// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GlobalHeader } from './GlobalHeader';

vi.mock('next/navigation', () => ({ useParams: () => ({}), usePathname: () => '/about' }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
});

it('shares news checks and clears both menu badges when either link is used', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async (url: string) => url === '/api/auth/status'
        ? new Response(null, { status: 204 })
        : Response.json({ created_at: '2025-01-01T00:00:00Z' }));
    vi.stubGlobal('fetch', send);
    const { container, unmount } = render(<GlobalHeader />);
    const badges = () => container.querySelectorAll('a[aria-label="News & Updates, new"]');
    const checks = () => send.mock.calls.filter(([url]) => url === '/api/announcements?latest=true');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(checks()).toHaveLength(1);
    expect(badges()).toHaveLength(2);
    fireEvent.click(badges()[1], { ctrlKey: true });
    expect(badges()).toHaveLength(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_800_000); });
    expect(checks()).toHaveLength(2);
    expect(badges()).toHaveLength(0);
    unmount();
    await vi.advanceTimersByTimeAsync(10_800_000);
    expect(checks()).toHaveLength(2);
});
