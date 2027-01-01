import type { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { authorizeCron } from '@/lib/cron-auth';
import { runCalendarRetention } from '@/features/ev-calendar/server/calendar-retention';
import { GET } from './route';

vi.mock('@/lib/cron-auth', () => ({ authorizeCron: vi.fn(() => null) }));
vi.mock('@/features/ev-calendar/server/calendar-retention', () => ({ runCalendarRetention: vi.fn() }));
vi.mock('@/lib/observability', () => ({
    observeRoute: (_path: string, handler: unknown) => handler,
    logEvent: vi.fn(),
}));

const request = {} as NextRequest;
const summary = { checked: 1, failed: 0, deleted: 1, clearedReturns: 0, legacyRemoved: 0 };

it('requires cron authorization before storage access', async () => {
    vi.mocked(authorizeCron).mockReturnValueOnce(new Response(null, { status: 401 }) as ReturnType<typeof authorizeCron>);
    expect((await GET(request)).status).toBe(401);
    expect(runCalendarRetention).not.toHaveBeenCalled();
});

it('returns counts on success and signals partial or total failure without details', async () => {
    vi.mocked(runCalendarRetention)
        .mockResolvedValueOnce(summary)
        .mockResolvedValueOnce({ ...summary, failed: 1 })
        .mockRejectedValueOnce(new Error('synthetic failure'));
    expect(await (await GET(request)).json()).toEqual({ success: true, ...summary });
    for (let i = 0; i < 2; i++) {
        const response = await GET(request);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ success: false });
    }
});
