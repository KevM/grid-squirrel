// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { timeline } from '@/features/rate-plans/components/rate-plan-test-fixtures';
import { useBillingTimeline } from './use-billing-timeline';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

it('keeps a new editor timeline when a slow poll finishes and stops polling', async () => {
    vi.useFakeTimers();
    const pending = Promise.withResolvers<Response>();
    const send = vi.fn(() => pending.promise);
    vi.stubGlobal('fetch', send);
    const running = timeline({ reattribution: {
        status: 'running', fromDate: '2026-01-01', toDate: null, totalDays: 10,
        processedDays: 1, updatedDays: 1, lastError: null, updatedAt: '2026-01-02T00:00:00Z',
    } });
    const { result } = renderHook(() => useBillingTimeline('home', running));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(send).toHaveBeenCalledTimes(1);
    const updated = timeline();
    act(() => result.current.setTimelineOverride(updated));
    await act(async () => {
        pending.resolve(Response.json(running));
        await vi.advanceTimersByTimeAsync(6000);
    });
    expect(result.current.timeline).toBe(updated);
    expect(send).toHaveBeenCalledTimes(1);
});

it('keeps the current timeline and reports a rejected retry', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Try later' }, { status: 409 })));
    const original = timeline();
    const { result } = renderHook(() => useBillingTimeline('home', original));
    await act(() => result.current.handleRetryReattribution());
    expect(result.current.timeline).toBe(original);
    expect(result.current.refreshStatus).toEqual({ type: 'error', message: 'Try later' });
    expect(result.current.retryLoading).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
});
