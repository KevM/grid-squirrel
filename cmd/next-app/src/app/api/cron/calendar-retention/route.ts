import { NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { runCalendarRetention } from '@/features/ev-calendar/server/calendar-retention';
import { withIoDeadline } from '@/lib/io-deadline';
import { logEvent, observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

async function handleGET(request: NextRequest) {
    const unauthorized = authorizeCron(request);
    if (unauthorized) return unauthorized;
    try {
        const summary = await withIoDeadline(50_000, () => runCalendarRetention());
        if (!summary.failed) {
            logEvent('info', 'cron.calendar-retention.completed', summary);
            return NextResponse.json({ success: true, ...summary });
        }
        logEvent('error', 'cron.calendar-retention.failed', summary);
    } catch {
        logEvent('error', 'cron.calendar-retention.failed', {});
    }
    return NextResponse.json({ success: false }, { status: 503 });
}

export const GET = observeRoute('/api/cron/calendar-retention', handleGET);
