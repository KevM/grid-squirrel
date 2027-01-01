import { NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { withIoDeadline } from '@/lib/io-deadline';
import { observeRoute } from '@/lib/observability';
import { refreshNextSolarAnalysis } from '@/features/solar/server/solar-analysis-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = observeRoute('/api/cron/solar-analysis', async (request: NextRequest) => {
    const unauthorized = authorizeCron(request);
    if (unauthorized) return unauthorized;
    const refreshed = await withIoDeadline(45_000, () => refreshNextSolarAnalysis());
    return NextResponse.json({ refreshed });
});
