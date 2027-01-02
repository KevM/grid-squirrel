import type { NextResponse } from 'next/server';
import type { TicketSession } from '@/lib/accounts/mobile-connect-ticket-repo';
import type { LoginSitesResult } from '@/lib/tesla-login-sites';
import { createMobileLoginHandoff } from '@/lib/mobile-login-handoff';
import { mobileCallbackResponse } from '@/lib/mobile-login-callback';

interface MobileHandoff {
    result: Extract<LoginSitesResult, { status: 'success' }>;
    mobileAttemptId: string;
    mobileChallenge: string;
    mobileState: string;
    mobileConnect?: TicketSession;
    sessionUserId: string;
    expectedSessionVersion?: number;
    showPause: boolean;
    archiveNotice?: boolean;
    clearAttempt: () => void;
    connectSessionEnded: () => NextResponse;
}

export async function finishMobileLogin({
    result, mobileAttemptId, mobileChallenge, mobileState, mobileConnect, sessionUserId,
    expectedSessionVersion, showPause, archiveNotice, clearAttempt, connectSessionEnded,
}: MobileHandoff) {
    // A connect keeps its session with no sites (like the web), so a fold into a Tesla account that
    // has none still lands the app on that account's no-sites screen instead of a deleted session.
    if (result.siteIds.length === 0 && !result.roles.includes('admin') && !mobileConnect) {
        clearAttempt();
        if (showPause) return mobileCallbackResponse({ error: 'connect_refused', reason: 'archive_pending', state: mobileState });
        return mobileCallbackResponse({ error: 'no_sites', state: mobileState });
    }
    let handoff: { code: string; attemptId: string };
    try {
        handoff = await createMobileLoginHandoff({
            attemptId: mobileAttemptId,
            codeChallenge: mobileChallenge,
            appState: mobileState,
            userId: sessionUserId,
            siteIds: result.siteIds,
            roles: result.roles,
            // A fold uses the target version read under lock. A reconnect keeps the ticket's version.
            ...(mobileConnect ? { allowNoSites: true, expectedSessionVersion } : {}),
            ...(mobileConnect && sessionUserId === mobileConnect.userId ? {
                continuation: { sessionId: mobileConnect.sessionId, originalIat: mobileConnect.originalIat },
            } : {}),
        });
    } catch (error) {
        if (mobileConnect && (error as { code?: string }).code === 'stale_session') return connectSessionEnded();
        console.error('[AuthCallback] Failed to create mobile login handoff', error);
        clearAttempt();
        return mobileCallbackResponse({ error: 'login_unavailable', state: mobileState });
    }
    clearAttempt();
    return mobileCallbackResponse({
        code: handoff.code, attempt: handoff.attemptId, state: mobileState,
        ...(showPause && archiveNotice ? { notice: 'archive_pending' as const } : {}),
    });
}
