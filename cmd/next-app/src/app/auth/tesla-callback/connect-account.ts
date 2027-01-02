import type { TicketSession } from '@/lib/accounts/mobile-connect-ticket-repo';
import { foldEmptyAccount, getConnectAccountSummary, type FoldRefusal } from '@/lib/accounts/account-fold';
import type { ConnectRefusalNotice } from '@/lib/accounts/connect-notice-cookie';
import { decideProviderConnect } from '@/lib/accounts/provider-connect';
import { getCurrentSession } from '@/lib/auth-checks';
import { isSessionLive, type SessionIdentity } from '@/lib/session-revocation-repo';
import { UserRepo } from '@/lib/user-repo';

type ConnectingAccount = NonNullable<Awaited<ReturnType<typeof connectingAccount>>>;
type ConnectDecision =
    | { kind: 'refuse'; notice: ConnectRefusalNotice }
    | { kind: 'stale' }
    | { kind: 'connected'; userId: string; folded: boolean; sessionVersion: number };

/** Re-read on each side of persistence. Checking eligibility must never fold an account. */
export async function checkConnect(from: ConnectingAccount, resolvedUserId: string) {
    const resolved = await getConnectAccountSummary(resolvedUserId);
    if (!resolved) return { kind: 'refuse', notice: { reason: 'resolved_account_inactive' } } as const;
    const decision = decideProviderConnect(from, resolved);
    if (decision.kind !== 'refuse') return decision;
    const notice: ConnectRefusalNotice = {
        reason: decision.reason,
        ...(decision.maskedEmail ? { maskedEmail: decision.maskedEmail } : {}),
    };
    return { kind: 'refuse', notice } as const;
}

/** Only the successful callback can complete a fold. The database rechecks the source session under lock. */
export async function completeConnect(from: ConnectingAccount, resolvedUserId: string, sourceSession?: SessionIdentity): Promise<ConnectDecision> {
    const decision = await checkConnect(from, resolvedUserId);
    if (decision.kind === 'refuse') return decision;
    if (decision.kind === 'same') return { kind: 'connected', userId: resolvedUserId, folded: false, sessionVersion: from.sessionVersion };
    const folded = await foldEmptyAccount({
        from: decision.from, into: decision.into, expectedFromSessionVersion: from.sessionVersion,
        ...(sourceSession ? {
            sourceSession: { sessionId: sourceSession.sessionId, originalIat: sourceSession.originalIat },
        } : {}),
    });
    if (!folded.ok && folded.reason === 'stale_session') return { kind: 'stale' };
    if (!folded.ok) return { kind: 'refuse', notice: { reason: foldRefusalReason(folded.reason) } };
    return { kind: 'connected', userId: decision.into, folded: true, sessionVersion: folded.targetSessionVersion };
}

function foldRefusalReason(reason: FoldRefusal): ConnectRefusalNotice['reason'] {
    if (reason === 'claimed') return 'owned_by_confirmed_account';
    if (reason === 'inactive') return 'resolved_account_inactive';
    return 'signed_in_account_not_empty';
}

/** The signed-in, active web account, whether it is empty and its session version, or null when there is none to connect to. */
export async function connectingAccount() {
    const session = await getCurrentSession();
    if (!session) return null;
    const summary = await getConnectAccountSummary(session.id);
    return summary?.isActive ? { ...summary, sessionVersion: session.sessionVersion } : null;
}

/** The account a ticket was issued for, while it is still active at that session version; otherwise null. */
export async function sessionBoundAccount(userId: string, sessionVersion: number) {
    const auth = await new UserRepo().getAuthState(userId);
    if (!auth?.isActive || auth.sessionVersion !== sessionVersion) return null;
    const summary = await getConnectAccountSummary(userId);
    return summary?.isActive ? { ...summary, sessionVersion } : null;
}

export async function mobileSessionCurrent(session: TicketSession) {
    return await isSessionLive(session) && !!await sessionBoundAccount(session.userId, session.sessionVersion);
}

export async function deletionRefusal(userId: string) {
    const account = await getConnectAccountSummary(userId);
    if (!account?.isActive) return 'inactive_account';
    if (account.confirmedEmail) return 'confirmed_account';
    return null;
}

export async function requiresAccountSignIn(userId: string) {
    return Boolean((await getConnectAccountSummary(userId))?.confirmedEmail);
}
