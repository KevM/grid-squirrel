// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { publishHistoryChange } from '@/features/site-state/history-events';
import { useHistoryChart } from './use-history-chart';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const options = { siteId: 'home', date: '2099-01-01', displayMode: 'SITE' as const, siteTimezone: 'UTC', minDate: '2099-01-01', live: false };
const response = (historyStart: string) => Response.json({ days: [], historyStart });

it('ignores a late refresh after navigating to another day', async () => {
    const pending = Promise.withResolvers<Response>();
    const fetchDays = vi.fn().mockResolvedValueOnce(response('first')).mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(response('second'));
    vi.stubGlobal('fetch', fetchDays);
    const { result, rerender } = renderHook((date: string) => useHistoryChart({ ...options, date }), { initialProps: options.date });
    await waitFor(() => expect(result.current.historyStart).toBe('first'));
    act(() => publishHistoryChange('home', [options.date]));
    expect(fetchDays).toHaveBeenLastCalledWith(expect.any(String), { cache: 'no-cache' });
    rerender('2099-01-02');
    await waitFor(() => expect(result.current.historyStart).toBe('second'));
    await act(async () => pending.resolve(response('late')));
    expect(result.current.historyStart).toBe('second');
});

it('retains a saved chart on refresh failure but clears it on navigation failure', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response('saved')).mockRejectedValue(new Error('offline')));
    const { result, rerender } = renderHook((date: string) => useHistoryChart({ ...options, date }), { initialProps: options.date });
    await waitFor(() => expect(result.current.historyStart).toBe('saved'));
    await act(async () => publishHistoryChange('home', [options.date]));
    expect(result.current.historyStart).toBe('saved');
    rerender('2099-01-02');
    await waitFor(() => expect(result.current.readFailed).toBe(true));
    expect(result.current.historyStart).toBeNull();
});
