import { NextResponse } from 'next/server';
import { observeRoute } from '@/lib/observability';
import { isUserAdmin } from '@/lib/auth-checks';
import { checkHealth } from '@/features/health/server/check-health';

export const dynamic = 'force-dynamic';

async function handleGET() {
    let isAdmin = false;
    try {
        isAdmin = await isUserAdmin();
    } catch (err) {
        console.warn('[HealthCheck] Auth check failed (e.g. DB outage), falling back to non-admin status:', err);
    }

    const report = await checkHealth(isAdmin);
    return NextResponse.json(report, { status: 'status' in report && report.status === 'error' ? 503 : 200 });
}

export const GET = observeRoute('/api/health', handleGET);
