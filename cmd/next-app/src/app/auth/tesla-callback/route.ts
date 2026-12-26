import { accountFingerprint, logEvent, observeRoute, setLogContext } from '@/lib/observability';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { foldEmptyAccount, getConnectAccountSummary, type FoldRefusal } from '@/lib/accounts/account-fold';
import { clearConnectNotice, setConnectNotice, type ConnectRefusalNotice } from '@/lib/accounts/connect-notice-cookie';
import { decideProviderConnect } from '@/lib/accounts/provider-connect';
import { getContinuingSession, getCurrentSession } from '@/lib/auth-checks';
import { isSessionLive, type SessionIdentity } from '@/lib/session-revocation-repo';
import { claimMobileConnectTicket, type TicketSession } from '@/lib/accounts/mobile-connect-ticket-repo';
import { UserRepo } from '@/lib/user-repo';
import { isSecureRequest } from '@/lib/request-security';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { LEGACY_TESLA_APP, teslaAppClientId, teslaAppSecret } from '@/lib/tesla-apps';
import { TeslaAuthService } from '@/lib/tesla-auth-service';
import { isLegacyHostRequest, legacyAppOrigin } from '@/lib/domain-move';
import { getAppBaseUrl } from '@/lib/url-utils';
import { createMobileLoginHandoff } from '@/lib/mobile-login-handoff';
import { mobileCallbackResponse, type MobileLoginErrorCode } from '@/lib/mobile-login-callback';
import { isValidAppState, isValidMobileLoginParameters } from '@/lib/mobile-login-validation';
import { issueWebSession, safeCallbackPath } from '@/lib/web-session';
import {
    LOGIN_ATTEMPT_SECONDS, isLoginPrefetch, isMobileAttemptState, loginAttemptCookieName, productionLoginRedirect, readLoginAttempt, teslaLoginBaseUrl,
} from '@/lib/tesla-login-attempt';

export const maxDuration = 60; // Allow up to 60 seconds on Vercel to avoid timeouts during slow Tesla API / JWKS calls

async function handleGET(request: NextRequest) {
    if (isLoginPrefetch(request)) return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    // A sign-in started on the old host just before the switch comes back there: Tesla only accepts
    // the redirect_uri it was sent, and the attempt cookie lives on that host. Finish it here.
    const onLegacyHost = isLegacyHostRequest(request);
    const canonical = onLegacyHost ? undefined : productionLoginRedirect(request);
    if (canonical) return NextResponse.redirect(canonical);
    const searchParams = request.nextUrl.searchParams;
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const redirectBaseUrl = onLegacyHost ? (legacyAppOrigin() ?? '') : teslaLoginBaseUrl(getAppBaseUrl(request));
    const callbackUrl = `${redirectBaseUrl}/auth/tesla-callback`;
    const cookieStore = await cookies();
    // v2 callbacks never borrow legacy cookies or another attempt's mobile metadata.
    // Keep the legacy reader for logins already in flight during deployment.
    const scoped = state?.startsWith('v2.') ?? false;
    const attemptName = state ? loginAttemptCookieName(state) : undefined;
    const attemptValue = attemptName ? cookieStore.get(attemptName)?.value : undefined;
    const attempt = readLoginAttempt(attemptValue);
    const savedState = scoped ? (attempt ? state : undefined) : cookieStore.get('auth_state')?.value;
    const savedNonce = scoped ? attempt?.nonce : cookieStore.get('auth_nonce')?.value;
    const savedCallback = scoped ? attempt?.callback : cookieStore.get('auth_callback')?.value;
    const mobileAttemptId = scoped ? attempt?.mobileAttemptId : cookieStore.get('auth_mobile_attempt')?.value;
    const mobileChallenge = scoped ? attempt?.mobileChallenge : cookieStore.get('auth_mobile_challenge')?.value;
    const mobileState = scoped ? attempt?.mobileState : cookieStore.get('auth_mobile_state')?.value;
    const hasMobileCookies = !!(mobileAttemptId || mobileChallenge || mobileState);
    let cleared = false;
    const clearAttempt = () => {
        if (cleared) return;
        cleared = true;
        if (scoped) {
            if (attemptName) cookieStore.delete(attemptName);
        } else {
            clearAuthAttemptCookies(cookieStore);
        }
    };
    // Consume this browser's attempt on every terminal path, including denial or throws.
    // Tesla's authorization code and the mobile handoff retain their server-side replay checks.
    if (scoped) clearAttempt();
    // Even a denial or lookup failure supersedes the previous Account result.
    if (attempt?.connectUserId && !hasMobileCookies && savedCallback === '/account') clearConnectNotice(cookieStore);
    // Ends a failed native sign-in with the app's own callback, so the sheet closes
    // instead of showing JSON. A marked state whose cookie is gone (expired, or a
    // cookieless browser context) still returns, without the unknown app state.
    const mobileFailure = (error: MobileLoginErrorCode) => {
        if (mobileState && isValidAppState(mobileState)) return mobileCallbackResponse({ error, state: mobileState });
        if (state && isMobileAttemptState(state)) return mobileCallbackResponse({ error });
        return undefined;
    };
    // An attempt that predates multi-app support (or has no cookie at all) belongs to the original app.
    const teslaApp = attempt?.teslaApp ?? LEGACY_TESLA_APP;
    logEvent('info', 'tesla.sign-in.callback', {
        loginId: attempt?.loginId, attemptFormat: scoped ? 'v2' : 'legacy', teslaApp,
        ageMs: attempt ? Date.now() - (attempt.expiresAt - LOGIN_ATTEMPT_SECONDS * 1000) : undefined,
    });
    if (!savedState || savedState !== state) {
        logEvent('warn', 'tesla.sign-in.continuity-rejected', {
            reason: scoped ? (attemptValue ? 'invalid-or-expired-attempt' : 'missing-attempt')
                : (savedState ? 'legacy-mismatch' : 'missing-legacy-cookie'),
            attemptFormat: scoped ? 'v2' : 'legacy',
            loginHost: request.nextUrl.host,
            callbackHost: new URL(callbackUrl).host,
        });
    }

    if (!code || !state) {
        if (hasMobileCookies) clearAttempt();
        return mobileFailure(searchParams.get('error') === 'access_denied' ? 'access_denied' : 'missing_code_or_state')
            ?? NextResponse.json({ error: 'Missing code or state' }, { status: 400 });
    }

    // Validate required environment variables. Both are read by
    // handleTeslaCallback via requireEnv: it throws on a missing one (deliberately,
    // so a misconfiguration can never be posted to Tesla as the literal string
    // "undefined"), and this check is what turns that loud throw into the clean
    // response below instead of a raw 500.
    //
    // Normalized the same way requireEnv normalizes, so this guard agrees with it on
    // what "missing" means. Raw truthiness would treat a whitespace-only value as
    // present, letting it past this check to fail during verification as a confusing
    // `invalid-id-token` instead of the clean response below.
    //
    // The credentials are the attempt's Tesla app's (see `teslaApp` above).
    //
    // Checked only for a callback that matches a login attempt. One that does not never reads
    // them: handleTeslaCallback rejects it as `state-mismatch` before anything else. Without
    // this, a cookieless probe (which defaults to the legacy app) would page the
    // misconfiguration monitor once that app's credentials are retired.
    const continuityHolds = !!savedState && savedState === state;
    const clientId = teslaAppClientId(teslaApp);
    const clientSecret = teslaAppSecret(teslaApp);
    if (continuityHolds && (!clientId || !clientSecret)) {
        logEvent('error', 'tesla.sign-in.misconfigured', {
            reason: 'missing_credentials', teslaApp,
            missing: !clientId && !clientSecret ? 'both' : !clientId ? 'client_id' : 'client_secret',
        });
        if (hasMobileCookies) clearAttempt();
        return mobileFailure('login_unavailable') ?? NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
    }

    if (hasMobileCookies && (!mobileAttemptId || !mobileChallenge || !mobileState
        || !isValidMobileLoginParameters(mobileChallenge, mobileState))) {
        clearAttempt();
        return mobileFailure('invalid_login_attempt') ?? NextResponse.json({ error: 'Invalid mobile login attempt' }, { status: 401 });
    }

    const connectUserId = scoped ? attempt?.connectUserId : undefined;
    // Switch on, Tesla is never a way to sign in on the web. A web attempt is either a connect, bound
    // at /login to the account that started it (which must still be the signed-in account), or a
    // signed-out account deletion, which may only reach an account with no confirmed email (checked
    // after the callback). Anything else stops here, before the code is exchanged. Mobile logins and
    // the switch-off path never read the session, so they behave exactly as before. A callback with no
    // matching attempt (expired, lost or forged), or a native one whose cookie is gone, is not judged
    // here: it falls through to `state-mismatch`, which closes an app sheet or answers 401.
    const webAccounts = accountsSignInEnabled() && !hasMobileCookies && continuityHolds && !isMobileAttemptState(state);
    const deletingSignedOut = webAccounts && !connectUserId && savedCallback === '/account-delete';
    const rejectWebAttempt = (reason: 'session_changed' | 'not_a_connect' | 'confirmed_account' | 'inactive_account' | 'no_account', to: string): never => {
        logEvent('warn', 'tesla.sign-in.web-rejected', { loginId: attempt?.loginId, reason });
        clearAttempt();
        redirect(to);
    };
    const signInFor = (callback: string | undefined) =>
        `/sign-in${callback ? `?callback=${encodeURIComponent(callback)}` : ''}`;
    // The signed-in iOS app connects Tesla through a ticket that /login only checked. The attempt cookie is
    // not signed, so it is never trusted to name an account: the claim below says whose ticket it is. Any
    // connect field on a native attempt that cannot be honoured (no ticket, a stray account, the switch
    // turned off) ends the sheet instead of falling through to a plain Tesla sign-in.
    const hasMobileConnectFields = hasMobileCookies && continuityHolds
        && (attempt?.connectTicket !== undefined || connectUserId !== undefined);
    const mobileConnectRefused = (reason: 'unknown' | 'used' | 'expired' | 'stale_session') => {
        logEvent('warn', 'accounts.mobile-connect-ticket.rejected', { reason });
        clearAttempt();
        return mobileFailure('connect_unavailable') ?? NextResponse.json({ error: 'Invalid mobile login attempt' }, { status: 401 });
    };
    let mobileConnect: TicketSession | undefined;
    let connectingFrom: Awaited<ReturnType<typeof connectingAccount>> = null;
    if (hasMobileConnectFields) {
        if (!accountsSignInEnabled() || connectUserId !== undefined || !attempt?.connectTicket) return mobileConnectRefused('unknown');
        const claim = await claimMobileConnectTicket(attempt.connectTicket);
        if (!claim.ok) return mobileConnectRefused(claim.reason);
        mobileConnect = claim;
        connectingFrom = await sessionBoundAccount(mobileConnect.userId, mobileConnect.sessionVersion);
        if (!connectingFrom) return mobileConnectRefused('stale_session');
        logEvent('info', 'accounts.mobile-connect-ticket.redeemed', { account: accountFingerprint(mobileConnect.userId) });
    } else if (webAccounts && connectUserId) {
        connectingFrom = await connectingAccount();
        if (connectingFrom?.id !== connectUserId) return rejectWebAttempt('session_changed', '/account');
    } else if (webAccounts && savedCallback !== '/account-delete') {
        return rejectWebAttempt('not_a_connect', signInFor(safeCallbackPath(savedCallback) ?? undefined));
    }
    // A refused connect: the web shows a notice on /account; the app gets the reason (never the masked email).
    const refuseConnect = (notice: ConnectRefusalNotice, extra: { resolved?: string } = {}): NextResponse => {
        if (!mobileConnect) setConnectNotice(cookieStore, notice, { secure: isSecureRequest(request) });
        logEvent('info', 'accounts.provider-connect.result', {
            provider: 'tesla', outcome: 'refused', reason: notice.reason,
            account: accountFingerprint(connectingFrom!.id),
            ...(extra.resolved ? { resolvedAccount: accountFingerprint(extra.resolved) } : {}),
        });
        clearAttempt();
        if (mobileConnect && mobileState) return mobileCallbackResponse({ error: 'connect_refused', reason: notice.reason, state: mobileState });
        redirect('/account');
    };
    // The connecting session ended mid-attempt: the web returns to /account, the app is told to start over.
    const connectSessionEnded = (): NextResponse => {
        if (!mobileConnect || !mobileState) return rejectWebAttempt('session_changed', '/account');
        logEvent('warn', 'accounts.mobile-connect-ticket.rejected', { reason: 'stale_session' });
        clearAttempt();
        return mobileCallbackResponse({ error: 'connect_unavailable', state: mobileState });
    };

    let prePersistResponse: (() => NextResponse) | undefined;
    const beforePersist = async ({ userId: resolvedUserId, accountExists }: { userId: string; accountExists: boolean }): Promise<boolean> => {
        if (connectingFrom) {
            if (mobileConnect && (!await isSessionLive(mobileConnect)
                || !await sessionBoundAccount(mobileConnect.userId, mobileConnect.sessionVersion))) {
                prePersistResponse = connectSessionEnded;
                return false;
            }
            if (accountExists) {
                const resolved = await getConnectAccountSummary(resolvedUserId);
                if (!resolved) {
                    prePersistResponse = () => refuseConnect({ reason: 'resolved_account_inactive' }, { resolved: resolvedUserId });
                    return false;
                }
                const decision = decideProviderConnect(connectingFrom, resolved);
                if (decision.kind === 'refuse') {
                    const notice: ConnectRefusalNotice = {
                        reason: decision.reason,
                        ...(decision.maskedEmail ? { maskedEmail: decision.maskedEmail } : {}),
                    };
                    prePersistResponse = () => refuseConnect(notice, { resolved: resolvedUserId });
                    return false;
                }
            }
        }
        if (deletingSignedOut) {
            const resolved = await getConnectAccountSummary(resolvedUserId);
            if (!resolved?.isActive) {
                prePersistResponse = () => rejectWebAttempt('inactive_account', signInFor('/account-delete'));
                return false;
            }
            if (resolved.confirmedEmail) {
                prePersistResponse = () => rejectWebAttempt('confirmed_account', signInFor('/account-delete'));
                return false;
            }
        }
        if (accountsSignInEnabled() && mobileAttemptId && mobileState && !mobileConnect) {
            const resolved = await getConnectAccountSummary(resolvedUserId);
            if (resolved?.confirmedEmail) {
                prePersistResponse = () => {
                    logEvent('warn', 'tesla.sign-in.mobile-rejected', { loginId: attempt?.loginId, reason: 'confirmed_account' });
                    clearAttempt();
                    return mobileCallbackResponse({ error: 'account_sign_in_required', state: mobileState });
                };
                return false;
            }
        }
        return true;
    };

    const eligibleMember = connectingFrom?.confirmedEmail && !connectingFrom.isEmpty
        && process.env.HOME_MEMBER_TESLA_CONNECT === 'on'
        && await new UserRepo().canAttachFirstTeslaLogin(connectingFrom.id);
    const memberSession = eligibleMember ? mobileConnect ?? await getContinuingSession() : null;
    const authService = new TeslaAuthService();
    let result: Awaited<ReturnType<TeslaAuthService['handleTeslaCallback']>>;
    try {
        result = await authService.handleTeslaCallback({
            code,
            state,
            savedState: savedState || '',
            savedNonce: savedNonce || '',
            callbackUrl,
            teslaApp,
            beforePersist,
            ...(memberSession && memberSession.userId === connectingFrom?.id
                && memberSession.sessionVersion === connectingFrom.sessionVersion
                ? { attachToMember: {
                    userId: memberSession.userId, sessionVersion: memberSession.sessionVersion,
                    sessionId: memberSession.sessionId, originalIat: memberSession.originalIat,
                } } : {}),
            // A connect creates an account only for an empty signed-in one; deleting never creates one.
            ...(connectingFrom ? { createAccount: connectingFrom.isEmpty } : deletingSignedOut ? { createAccount: false } : {}),
        });
    } catch (error) {
        if (!hasMobileCookies) throw error;
        console.error('[AuthCallback] Mobile Tesla callback failed unexpectedly', error);
        clearAttempt();
        return mobileFailure('login_unavailable') ?? NextResponse.json({ error: 'Mobile login failed' }, { status: 500 });
    }

    if (result.status === 'success') setLogContext({ siteIds: result.siteIds });
    logEvent(result.status === 'success' ? 'info' : 'warn', 'tesla.sign-in.result', {
        teslaApp,
        outcome: result.status,
        // Without these a failed sign-in only says "fleet-api-failed", not which step failed.
        ...(result.status === 'fleet-api-failed' ? { reason: result.reason } : {}),
        ...(result.status === 'token-exchange-failed' ? { statusCode: result.statusCode } : {}),
    });

    if (result.status === 'state-mismatch') {
        if (hasMobileCookies) clearAttempt();
        return mobileFailure('state_mismatch') ?? NextResponse.json({ error: 'State mismatch' }, { status: 401 });
    }
    if (result.status === 'token-exchange-failed') {
        if (hasMobileCookies) clearAttempt();
        return mobileFailure('token_exchange_failed') ?? NextResponse.json({ error: 'Failed to exchange token' }, { status: result.statusCode });
    }
    if (result.status === 'invalid-id-token') {
        if (hasMobileCookies) clearAttempt();
        return mobileFailure('invalid_id_token') ?? NextResponse.json({ error: 'Invalid ID token' }, { status: 401 });
    }
    if (result.status === 'nonce-mismatch') {
        if (hasMobileCookies) clearAttempt();
        return mobileFailure('nonce_mismatch') ?? NextResponse.json({ error: 'Nonce mismatch' }, { status: 401 });
    }
    if (result.status === 'registration-paused') {
        clearAttempt();
        logEvent('warn', 'emergency.blocked', { control: 'registration_paused' });
        return mobileFailure('login_unavailable') ?? NextResponse.json({ error: 'New accounts are temporarily paused.' }, { status: 503 });
    }
    if (result.status === 'db-error') {
        clearAttempt();
        return mobileFailure('login_unavailable') ?? NextResponse.json({ error: 'Could not finish Tesla sign-in' }, { status: 500 });
    }
    if (result.status === 'identity-conflict' && connectingFrom) {
        // A connect never signs the signed-in account out.
        return refuseConnect({ reason: 'identity_conflict' });
    }
    if (result.status === 'identity-conflict') {
        // Another Tesla account already owns this email here. Nothing was
        // stored; never issue a session or a handoff for either account.
        clearAttempt();
        cookieStore.delete('site_auth');
        return mobileFailure('account_conflict')
            ?? NextResponse.json({ error: 'This Tesla account cannot sign in to the existing Grid Squirrel account for its email' }, { status: 409 });
    }
    if (result.status === 'stale-session' && connectingFrom) {
        return connectSessionEnded();
    }
    if (result.status === 'stale-session') {
        clearAttempt();
        return mobileFailure('connect_unavailable') ?? NextResponse.json({ error: 'Could not finish Tesla sign-in' }, { status: 401 });
    }
    if (result.status === 'no-account' && connectingFrom) {
        return refuseConnect({ reason: 'signed_in_account_not_empty' });
    }
    if (result.status === 'no-energy-products' && connectingFrom) {
        return refuseConnect({ reason: 'no_energy_products' });
    }
    if (result.status === 'no-account' && deletingSignedOut) {
        // No account for this Tesla login, so there is nothing to delete.
        return rejectWebAttempt('no_account', '/account-delete/done?reason=no-account');
    }
    if (result.status === 'no-account') {
        // Defensive fallback: `createAccount: false` is only passed when connecting, which
        // is handled above, so a plain sign-in should never get here.
        clearAttempt();
        cookieStore.delete('site_auth');
        return mobileFailure('login_unavailable')
            ?? NextResponse.json({ error: 'Could not finish Tesla sign-in' }, { status: 500 });
    }
    if (result.status === 'no-energy-products') {
        // Nothing was stored for this account, so there is no session to issue.
        clearAttempt();
        if (mobileAttemptId && mobileChallenge && mobileState) {
            return mobileCallbackResponse({ error: 'no_sites', state: mobileState });
        }
        cookieStore.delete('site_auth');
        const callbackParam = savedCallback ? `&callback=${encodeURIComponent(savedCallback)}` : '';
        redirect(`/no-sites?reason=no-products${callbackParam}`);
    }
    if (result.status === 'refused') {
        if (prePersistResponse) return prePersistResponse();
        clearAttempt();
        return mobileFailure('login_unavailable') ?? NextResponse.json({ error: 'Could not finish Tesla sign-in' }, { status: 403 });
    }
    if (result.status === 'fleet-api-failed') {
        clearAttempt();
        return mobileFailure('product_import_failed') ?? NextResponse.json({ error: 'Failed to load Tesla products' }, { status: 502 });
    }

    // Success flow - generate cookie & sign JWT
    if (result.status === 'success') {
        const showPause = result.archivePending && savedCallback !== '/account-delete';
        const pausePath = '/no-sites?reason=archive-pending'
            + (savedCallback ? `&callback=${encodeURIComponent(savedCallback)}` : '');
        let sessionUserId = result.userId;
        let expectedSessionVersion: number | undefined;
        if (connectingFrom) {
            // The app's account may have signed out everywhere while Tesla was open; the web re-checks its
            // continuing session at issue time, so this is the mobile equivalent.
            if (mobileConnect && (!await isSessionLive(mobileConnect)
                || !await sessionBoundAccount(mobileConnect.userId, mobileConnect.sessionVersion))) return connectSessionEnded();
            const decision = await decideConnect(connectingFrom, result.userId, mobileConnect);
            if (decision.kind === 'refuse') return refuseConnect(decision.notice, { resolved: result.userId });
            if (decision.kind === 'stale') return connectSessionEnded();
            sessionUserId = decision.userId;
            if (mobileConnect) expectedSessionVersion = decision.sessionVersion;
            logEvent('info', 'accounts.provider-connect.result', {
                provider: 'tesla', outcome: decision.folded ? 'folded' : 'same',
                account: accountFingerprint(connectingFrom.id), resolvedAccount: accountFingerprint(result.userId),
            });
            if (!mobileConnect) clearConnectNotice(cookieStore);
        }
        if (deletingSignedOut) {
            // A confirmed account deletes itself after signing in by email; an inactive one gets no session.
            const resolved = await getConnectAccountSummary(result.userId);
            if (!resolved?.isActive) return rejectWebAttempt('inactive_account', signInFor('/account-delete'));
            if (resolved.confirmedEmail) return rejectWebAttempt('confirmed_account', signInFor('/account-delete'));
        }
        // Switch on, an account with a confirmed email (passkeys need one too) signs in to the app by email or
        // passkey, never by a plain Tesla login: that would skip both. The app's current build never offers it;
        // an older build, or a build that could not read the switch, is told why instead of getting a session.
        if (accountsSignInEnabled() && mobileAttemptId && mobileState && !mobileConnect) {
            const resolved = await getConnectAccountSummary(result.userId);
            if (resolved?.confirmedEmail) {
                logEvent('warn', 'tesla.sign-in.mobile-rejected', { loginId: attempt?.loginId, reason: 'confirmed_account' });
                clearAttempt();
                return mobileCallbackResponse({ error: 'account_sign_in_required', state: mobileState });
            }
        }
        await new HistoryOnboardingRepo().resumePausedForUser(sessionUserId).catch(() => 0);
        if (mobileAttemptId && mobileChallenge && mobileState) {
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
                ...(showPause && attempt?.archiveNotice ? { notice: 'archive_pending' as const } : {}),
            });
        }

        // A signed-in account connecting Tesla keeps a session even with no sites; the gate shows no-sites.
        const allowZeroSitesForDeletion = savedCallback === '/account-delete' || !!connectingFrom;
        if (result.siteIds.length === 0 && !result.roles.includes('admin') && !allowZeroSitesForDeletion) {
            cookieStore.delete('site_auth');
            clearAttempt();
            const callbackParam = savedCallback ? `?callback=${encodeURIComponent(savedCallback)}` : '';
            redirect(showPause ? pausePath : `/no-sites${callbackParam}`);
        }

        if (result.siteIds.length > 0 || result.roles.includes('admin') || allowZeroSitesForDeletion) {
            // Reconnecting the signed-in account continues its session; a fold starts one for another account.
            const continuing = connectingFrom && sessionUserId === connectingFrom.id
                ? { continuingSessionVersion: connectingFrom.sessionVersion } : undefined;
            const claims = { siteIds: result.siteIds, roles: result.roles };
            const issued = continuing
                ? await issueWebSession(sessionUserId, request, 'tesla', claims, continuing)
                : await issueWebSession(sessionUserId, request, 'tesla', claims);
            // A sign out everywhere landed during the Tesla exchange: never hand back a replacement session.
            if (!issued) return rejectWebAttempt('session_changed', '/account');
            if (showPause) {
                clearAttempt();
                redirect(pausePath);
            }
            // Session issuance clears earlier notices, including refusals.
            if (connectingFrom && savedCallback === '/account') {
                setConnectNotice(cookieStore, {
                    reason: result.noEnergyProducts ? 'connected_no_products' : 'connected',
                }, { secure: isSecureRequest(request) });
            }
        }
    }

    // Clean up auth cookies
    clearAttempt();

    redirect(safeCallbackPath(savedCallback) ?? '/');
}

type ConnectingAccount = NonNullable<Awaited<ReturnType<typeof connectingAccount>>>;
type ConnectDecision =
    | { kind: 'refuse'; notice: ConnectRefusalNotice }
    | { kind: 'stale' }
    | { kind: 'connected'; userId: string; folded: boolean; sessionVersion: number };

/**
 * What connecting the Tesla login (`resolvedUserId`) means for the account that started the attempt:
 * the same account, an empty account folded into the Tesla one, or a refusal. Shared by the web
 * (cookie session) and the app (ticket), which differ only in how they answer; `stale` means the
 * connecting account signed out everywhere before the fold landed.
 */
async function decideConnect(from: ConnectingAccount, resolvedUserId: string, sourceSession?: SessionIdentity): Promise<ConnectDecision> {
    const resolved = await getConnectAccountSummary(resolvedUserId);
    if (!resolved) return { kind: 'refuse', notice: { reason: 'resolved_account_inactive' } };
    const decision = decideProviderConnect(from, resolved);
    if (decision.kind === 'refuse') {
        return { kind: 'refuse', notice: { reason: decision.reason, ...(decision.maskedEmail ? { maskedEmail: decision.maskedEmail } : {}) } };
    }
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
async function connectingAccount() {
    const session = await getCurrentSession();
    if (!session) return null;
    const summary = await getConnectAccountSummary(session.id);
    return summary?.isActive ? { ...summary, sessionVersion: session.sessionVersion } : null;
}

/** The account a ticket was issued for, while it is still active at that session version; otherwise null. */
async function sessionBoundAccount(userId: string, sessionVersion: number) {
    const auth = await new UserRepo().getAuthState(userId);
    if (!auth?.isActive || auth.sessionVersion !== sessionVersion) return null;
    const summary = await getConnectAccountSummary(userId);
    return summary?.isActive ? { ...summary, sessionVersion } : null;
}

function clearAuthAttemptCookies(cookieStore: Awaited<ReturnType<typeof cookies>>): void {
    cookieStore.delete('auth_state');
    cookieStore.delete('auth_nonce');
    cookieStore.delete('auth_callback');
    cookieStore.delete('auth_mobile_attempt');
    cookieStore.delete('auth_mobile_challenge');
    cookieStore.delete('auth_mobile_state');
}


export const GET = observeRoute('/auth/tesla-callback', handleGET);
