import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { isPaused } from '@/lib/emergency-controls';
import { getTransientMapStops, syncSiteCalendars } from '@/lib/ev-calendar/calendar-sync-service';
import { POST as mcp } from './mcp/route';
import { POST as register } from './oauth/register/route';
import { POST as token } from './oauth/token/route';
import { POST as grants } from './oauth/grants/route';
import { GET as billing } from './integrations/v1/billing/route';
import { GET as markup, POST as render } from './trmnl/markup/route';
import { GET as manage, POST as update } from './trmnl/manage/route';
import { POST as handoff } from './trmnl/manage/handoff/route';
import { POST as consume } from './trmnl/manage/handoff/consume/route';
import { POST as setup } from './trmnl/setup/route';
import { POST as webhook } from './trmnl/webhook/route';

const query = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db', () => ({ pool: { query } }));

it('blocks only the selected integration before processing credentials or payloads', async () => {
    for (const [control, handlers] of [
        ['ai_paused', [mcp, register, token]],
        ['billing_paused', [grants, billing]],
        ['trmnl_paused', [markup, render, manage, update, handoff, consume, setup, webhook]],
    ] as const) {
        for (const handler of handlers) {
            query.mockResolvedValueOnce({
                rows: [{ ai_paused: false, billing_paused: false, trmnl_paused: false, [control]: true }],
            });
            const response = await handler(new NextRequest('https://gridsquirrel.app/'));
            expect(response.status).toBe(503);
            expect(response.headers.get('cache-control')).toContain('no-store');
        }
    }
});

it('pauses forced calendar sync and transient map reads', async () => {
    query.mockResolvedValue({ rows: [{ calendars_paused: true }] });
    expect(await syncSiteCalendars('site', undefined, { force: true })).toEqual({ status: 'paused', subscriptions: [] });
    expect(await getTransientMapStops('site', null)).toEqual({ home: null, stops: [] });
});

it('fails closed for missing or unreadable settings and sees recovery immediately', async () => {
    query.mockResolvedValueOnce({ rows: [] })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ rows: [{ ai_paused: false }] });
    expect(await isPaused('ai_paused')).toBe(true);
    expect(await isPaused('ai_paused')).toBe(true);
    expect(await isPaused('ai_paused')).toBe(false);
});
