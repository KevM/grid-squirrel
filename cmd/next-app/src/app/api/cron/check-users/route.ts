import { purgeSupportAudits } from '@/lib/support-access/retention';
import { reconcileGrantEnds } from '@/lib/support-access/grants';
import { authorizeCron } from '@/lib/cron-auth';
import { flushLogEvents, logEvent, observeRoute } from '@/lib/observability';
export const dynamic = 'force-dynamic';
// Without this the function gets the platform default (about 10 s) and is killed
// mid-run every night, before user verification starts. Hobby caps it at 60 s;
// the 50 s deadline below stops new work in time to finish.
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { pool } from '@/lib/db';
import { isDevDatabase } from '@/lib/history-archive/bucket-guard';
import { UserRepo } from '@/lib/user-repo';
import { reconcileDueMemberships } from '@/lib/site-membership-daily';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { SiteRepo } from '@/lib/site-repo';
import { cleanupExpiredOAuthRecords, type OAuthCleanupCounts } from '@/lib/oauth/oauth-repo';

async function handleGET(request: NextRequest) {
    try {
        const unauthorized = authorizeCron(request);
        if (unauthorized) return unauthorized;
        // pg_cron schedules this on the dev copy too (migrations may not name the dev marker);
        // its scrubbed accounts have no tokens, so a check would only rewrite their status.
        if (await isDevDatabase(pool)) {
            return NextResponse.json({ success: true, stopped: 'dev-database' });
        }

        logEvent('info', 'cron.check-users.started');
        flushLogEvents();
        const userRepo = new UserRepo();
        const shared = siteMembershipEnabled();
        const deadline = shared ? Date.now() + 50_000 : Infinity;
        // Run before account verification can consume the daily time budget.
        try {
            const { overdue, missed } = await purgeSupportAudits(pool);
            if (missed) logEvent('error', 'support-access.purge.missed');
            if (overdue) logEvent('error', 'support-access.purge.overdue');
        } catch {
            logEvent('error', 'support-access.purge.failed');
        }
        // Read-only backstop for crashes or failed follow-up. Only the operator
        // retry path may resume an outstanding erasure.
        try {
            const { rows: [archive] } = await pool.query<{ blocked: boolean; overdue: boolean }>(`
                SELECT EXISTS (SELECT FROM "ArchiveErasure" WHERE verified_at IS NULL
                    AND escalate_at <= now()) AS blocked,
                    EXISTS (SELECT FROM "ArchiveErasure" WHERE verified_at IS NULL
                    AND verify_by <= now()) AS overdue`);
            if (archive.overdue) logEvent('error', 'history-archive.erasure.overdue');
            else if (archive.blocked) logEvent('error', 'history-archive.erasure.blocked', { escalateWithinBusinessDays: 1 });
        } catch {
            logEvent('error', 'history-archive.erasure.check-failed');
        }
        if (shared) await new SiteRepo().repairAllConnections();
        const memberships = shared ? await reconcileDueMemberships(deadline) : null;
        const result = await userRepo.verifyAllUserStatuses(deadline);

        try {
            await reconcileGrantEnds();
        } catch {
            logEvent('error', 'support-access.end-audit.failed');
        }

        let oauthCleanup: OAuthCleanupCounts | null = null;
        try {
            oauthCleanup = await cleanupExpiredOAuthRecords();
        } catch (error) {
            logEvent('warn', 'oauth.cleanup.failed', { error });
        }

        logEvent('info', 'cron.check-users.completed', {
            summary: result,
            ...(shared ? { memberships } : {}),
            ...(oauthCleanup ? { oauthCleanup } : {}),
        });

        return NextResponse.json({
            success: true,
            summary: result,
            ...(shared ? { memberships } : {}),
            ...(oauthCleanup ? { oauthCleanup } : {}),
        });

    } catch (error) {
        logEvent('error', 'cron.check-users.failed', { error });
        return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }
}

export const GET = observeRoute('/api/cron/check-users', handleGET);
