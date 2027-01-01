import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { logEvent } from '@/lib/observability';
import type { Diagnostics, HealthResponse } from '../contracts/health';
import { checkStorage, databaseTime, storageCounts } from './health-repo';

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

export async function checkHealth(admin: boolean): Promise<HealthResponse> {
    let database: Diagnostics['database'];
    let schema: Diagnostics['schema'] = { status: 'unknown', details: {} };
    try {
        const time = await databaseTime();
        database = { status: 'ok', message: `Connected. Server time: ${time}` };
    } catch (error) {
        console.error('[HealthCheck] Database connection error:', error);
        database = { status: 'error', message: 'Database connection failed' };
    }

    const hasDbUrl = Boolean(process.env.DATABASE_URL);
    if (database.status === 'ok') {
        try {
            if (admin) schema = { status: 'ok', details: await storageCounts() };
            else await checkStorage();
        } catch (error) {
            console.error('[HealthCheck] Schema check error:', error);
            schema = { status: 'error', message: 'Schema check failed' };
        }
        await checkBatteryRestoration();
    } else {
        logEvent('error', 'battery-hold.watchdog.failed');
    }

    if (!admin) {
        return { status: database.status === 'ok' && schema.status !== 'error' && hasDbUrl ? 'ok' : 'error' };
    }
    return {
        database,
        schema,
        tesla: { status: 'ok', message: 'API Check Skipped (Requires User Context)' },
        env: { status: hasDbUrl ? 'ok' : 'error', details: { hasDbUrl, nodeEnv: process.env.NODE_ENV } },
    };
}
