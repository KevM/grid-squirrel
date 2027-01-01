import { NextResponse } from 'next/server';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { logEvent, observeRoute } from '@/lib/observability';
import { pool } from '@/lib/db';
import { isUserAdmin } from '@/lib/auth-checks';

export const dynamic = 'force-dynamic';

export interface HealthCheckStatus {
    status: 'ok' | 'warning' | 'error' | 'unknown';
    message?: string;
    details?: Record<string, unknown>;
    products?: { id: number; site_name: string }[];
}

export interface HealthChecks {
    database: HealthCheckStatus;
    schema: HealthCheckStatus;
    tesla: HealthCheckStatus;
    env: HealthCheckStatus;
}

// The external uptime probe runs even if pg_cron or the restore queue gate fails.
// Keep individual household incidents out of the public availability response.
async function checkBatteryRestoration() {
    try {
        const counts = await new BatteryHoldRepo().restoreHealth();
        if (counts.expired || counts.stale || counts.uncertain || counts.verificationLate) {
            logEvent('warn', 'battery-hold.watchdog.overdue', { ...counts });
        } else {
            logEvent('info', 'battery-hold.watchdog.ok');
        }
    } catch {
        logEvent('error', 'battery-hold.watchdog.failed');
    }
}

async function handleGET() {
    let isAdmin = false;
    try {
        isAdmin = await isUserAdmin();
    } catch (err) {
        console.warn('[HealthCheck] Auth check failed (e.g. DB outage), falling back to non-admin status:', err);
    }

    const checks: HealthChecks = {
        database: { status: 'unknown', message: '' },
        schema: { status: 'unknown', details: {} },
        tesla: { status: 'unknown', message: '' },
        env: { status: 'unknown', details: {} }
    };

    // 1. Database Connection Check
    try {
        const res = await pool.query('SELECT NOW() as time');
        checks.database = {
            status: 'ok',
            message: `Connected. Server time: ${res.rows[0].time}`
        };
    } catch (error) {
        console.error('[HealthCheck] Database connection error:', error);
        checks.database = { status: 'error', message: 'Database connection failed' };
    }

    // 2. Schema/Data Check
    if (checks.database.status === 'ok') {
        try {
            const siteCount = await pool.query('SELECT COUNT(*) FROM "Site"');
            // Day records hold the history; raw rows are a transitional write buffer. Empty records hold no samples.
            const dayCount = await pool.query(`SELECT COUNT(*) FROM "EnergyDayArchive" WHERE status IS DISTINCT FROM 'empty'`);

            checks.schema = {
                status: 'ok',
                details: {
                    sites: parseInt(siteCount.rows[0].count),
                    energyDays: parseInt(dayCount.rows[0].count)
                }
            };
        } catch (error) {
            console.error('[HealthCheck] Schema check error:', error);
            checks.schema = { status: 'error', message: 'Schema check failed' };
        }
    }

    if (checks.database.status === 'ok') await checkBatteryRestoration();
    else logEvent('error', 'battery-hold.watchdog.failed');

    // 3. Tesla API Check
    checks.tesla = { status: 'ok', message: 'API Check Skipped (Requires User Context)' };

    // 4. Env Check
    checks.env = {
        status: process.env.DATABASE_URL ? 'ok' : 'error',
        details: {
            hasDbUrl: !!process.env.DATABASE_URL,
            nodeEnv: process.env.NODE_ENV
        }
    };

    // For public / non-admin callers, return a minimal status object without leaking internal details
    if (!isAdmin) {
        const isHealthy = checks.database.status === 'ok' && checks.schema.status === 'ok' && checks.env.status === 'ok';
        return NextResponse.json(
            { status: isHealthy ? 'ok' : 'error' },
            { status: isHealthy ? 200 : 503 }
        );
    }

    return NextResponse.json(checks, { status: 200 });
}

export const GET = observeRoute('/api/health', handleGET);
