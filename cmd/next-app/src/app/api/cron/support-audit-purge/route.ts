import { NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { pool } from '@/lib/db';
import { isDevDatabase } from '@/lib/history-archive/bucket-guard';
import { logEvent, observeRoute } from '@/lib/observability';
import { purgeSupportAudits } from '@/lib/support-access/retention';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function handleGET(request: NextRequest) {
    const unauthorized = authorizeCron(request);
    if (unauthorized) return unauthorized;
    try {
        if (await isDevDatabase(pool)) {
            return NextResponse.json({ success: true, stopped: 'dev-database' });
        }
        const { overdue, missed } = await purgeSupportAudits(pool);
        if (missed) logEvent('error', 'support-access.purge.missed');
        if (overdue) logEvent('error', 'support-access.purge.overdue');
        return NextResponse.json({ success: true });
    } catch {
        logEvent('error', 'support-access.purge.failed');
        return NextResponse.json({ success: false }, { status: 503 });
    }
}

export const GET = observeRoute('/api/cron/support-audit-purge', handleGET);
