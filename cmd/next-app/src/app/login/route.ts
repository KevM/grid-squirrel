import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { getCurrentUser } from '@/lib/auth-checks';
import { getAppBaseUrl } from '@/lib/url-utils';
import { mobileCallbackResponse } from '@/lib/mobile-login-callback';
import { isValidAppState, isValidMobileLoginParameters } from '@/lib/mobile-login-validation';
import { isSecureRequest } from '@/lib/request-security';
import { consentTeslaApp, teslaAppClientId, type TeslaAppId } from '@/lib/tesla-apps';
import { buildTeslaAuthorizeUrl } from '@/lib/tesla-authorize-url';
import { peekMobileConnectTicket } from '@/lib/accounts/mobile-connect-ticket-repo';
import { UserRepo } from '@/lib/user-repo';
import { logEvent, observeRoute } from '@/lib/observability';
import {
  LOGIN_ATTEMPT_SECONDS, MAX_LOGIN_ATTEMPTS, isAttemptCookie, isLoginPrefetch,
  loginAttemptCookieName, newLoginAttemptState, productionLoginRedirect, safeLoginCallback, teslaLoginBaseUrl,
  type TeslaLoginAttempt,
} from '@/lib/tesla-login-attempt';

async function handleGET(request: NextRequest) {
  if (isLoginPrefetch(request)) return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  const canonical = productionLoginRedirect(request);
  if (canonical) return NextResponse.redirect(canonical);

  const searchParams = request.nextUrl.searchParams;
  const callback = searchParams.get('callback');
  const forceLogin = searchParams.get('switch_account') === '1';
  const mobileChallenge = searchParams.get('mobile_challenge');
  const mobileState = searchParams.get('mobile_state');

  const isMobileLogin = mobileChallenge !== null || mobileState !== null;
  if (isMobileLogin && (!mobileChallenge || !mobileState || !isValidMobileLoginParameters(mobileChallenge, mobileState))) {
    return new Response('Invalid mobile login request', { status: 400 });
  }

  // With the accounts switch on, Tesla is not a way to sign in on the web: a signed-out
  // visitor goes to /sign-in instead. Mobile logins and account deletion still go to Tesla,
  // and a signed-in visitor goes to Tesla to connect or reconnect. Checked before any cookie write.
  // The signed-in account is recorded in the attempt, so the callback connects only that account.
  const safeCallback = safeLoginCallback(callback);
  const webAccounts = accountsSignInEnabled() && !isMobileLogin;
  const connectingUser = webAccounts ? await getCurrentUser() : null;
  if (webAccounts && safeCallback !== '/account-delete' && !connectingUser) {
    redirect(`/sign-in${safeCallback ? `?callback=${encodeURIComponent(safeCallback)}` : ''}`);
  }

  // Intercept a missing client id rather than letting requireEnv throw, matching
  // what /auth/tesla-callback already does. A throw here is user-visible on iOS:
  // no pwusage://auth/callback is ever produced, so the app reports
  // `invalidCallback` and presents a raw Next.js 500 page instead of
  // `AuthError.serverRejectedLogin`.
  //
  // Normalized the same way requireEnv normalizes, so this guard agrees with it
  // on what "missing" means; raw truthiness would let a whitespace-only value
  // through to fail later as a confusing authorize-URL rejection.
  //
  // Deliberately positioned before the cookie writes so a misconfigured deploy
  // emits no Set-Cookie headers at all.
  //
  // The client id belongs to the consent app (`TESLA_CONSENT_APP`); an unknown app
  // name is the same misconfiguration and takes the same clean response.
  let teslaApp: TeslaAppId | undefined;
  try {
    teslaApp = consentTeslaApp();
  } catch {
    // The message names the bad value of TESLA_CONSENT_APP; the reason is enough to find it.
  }
  const clientId = teslaApp ? teslaAppClientId(teslaApp) : undefined;
  if (!teslaApp || !clientId) {
    logEvent('error', 'tesla.sign-in.misconfigured', {
      reason: teslaApp ? 'missing_credentials' : 'unknown_consent_app',
      ...(teslaApp ? { teslaApp } : {}),
      loginKind: isMobileLogin ? 'mobile' : 'web',
    });
    if (mobileState && isValidAppState(mobileState)) {
      return mobileCallbackResponse({ error: 'login_unavailable', state: mobileState });
    }
    return NextResponse.json({ error: 'Server misconfigured' }, { status: 500 });
  }

  const cookieStore = await cookies();
  const pendingCount = cookieStore.getAll().filter(cookie => isAttemptCookie(cookie.name)).length;
  if (pendingCount >= MAX_LOGIN_ATTEMPTS) {
    logEvent('warn', 'tesla.sign-in.limited', { pendingCount });
    if (mobileState && isValidAppState(mobileState)) {
      return mobileCallbackResponse({ error: 'login_unavailable', state: mobileState });
    }
    return NextResponse.json({ error: 'Several sign-ins are already in progress. Finish one or try again in 10 minutes.' },
      { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(LOGIN_ATTEMPT_SECONDS) } });
  }
  // A signed-in app opens this sheet with a single-use ticket instead of a cookie (the sheet does not
  // share the app's cookies). Only peeked here (a reload must still work); the callback claims it and takes
  // the account from the database. Web logins ignore the parameter.
  let mobileConnectTicket: string | undefined;
  const connectTicket = searchParams.get('connect_ticket');
  // A connect attempt that cannot be honoured (switch off, empty ticket) ends here: it must never fall back to a
  // plain Tesla sign-in that could swap the app's session to another account.
  if (isMobileLogin && mobileState && searchParams.has('connect_ticket')) {
    if (!connectTicket || !accountsSignInEnabled()) {
      logEvent('warn', 'accounts.mobile-connect-ticket.rejected', { reason: 'unknown' });
      return mobileCallbackResponse({ error: 'connect_unavailable', state: mobileState });
    }
    const claim = await peekMobileConnectTicket(connectTicket);
    let rejection: 'unknown' | 'used' | 'expired' | 'stale_session' | undefined = claim.ok ? undefined : claim.reason;
    if (claim.ok) {
      const auth = await new UserRepo().getAuthState(claim.userId);
      if (!auth?.isActive || auth.sessionVersion !== claim.sessionVersion) rejection = 'stale_session';
      else mobileConnectTicket = connectTicket;
    }
    if (rejection || !mobileConnectTicket) {
      logEvent('warn', 'accounts.mobile-connect-ticket.rejected', { reason: rejection });
      return mobileCallbackResponse({ error: 'connect_unavailable', state: mobileState });
    }
  }
  const state = newLoginAttemptState(isMobileLogin);
  const nonce = crypto.randomBytes(16).toString('hex');
  const attempt: TeslaLoginAttempt = {
    nonce,
    loginId: crypto.randomUUID(),
    expiresAt: Date.now() + LOGIN_ATTEMPT_SECONDS * 1000,
    callback: safeCallback,
    teslaApp,
    ...(connectingUser ? { connectUserId: connectingUser.id } : {}),
    ...(mobileConnectTicket ? { connectTicket: mobileConnectTicket } : {}),
    ...(isMobileLogin && mobileChallenge && mobileState ? {
      mobileAttemptId: crypto.randomUUID(), mobileChallenge, mobileState,
      // Older iOS clients reject unknown callback parameters.
      ...(searchParams.get('archive_notice') === '1' ? { archiveNotice: true } : {}),
    } : {}),
  };
  const cookieName = loginAttemptCookieName(state);
  if (!cookieName) throw new Error('Invalid generated login attempt');
  cookieStore.set(cookieName, JSON.stringify(attempt), {
    httpOnly: true, secure: isSecureRequest(request), sameSite: 'lax', path: '/', maxAge: LOGIN_ATTEMPT_SECONDS,
  });
  logEvent('info', 'tesla.sign-in.started', {
    loginId: attempt.loginId, loginKind: isMobileLogin ? 'mobile' : 'web', pendingCount, teslaApp,
    loginHost: request.nextUrl.host, callbackHost: new URL(teslaLoginBaseUrl(getAppBaseUrl(request))).host,
  });

  const redirectBaseUrl = teslaLoginBaseUrl(getAppBaseUrl(request));
  const callbackUrl = `${redirectBaseUrl}/auth/tesla-callback`;
  redirect(buildTeslaAuthorizeUrl({ state, nonce, callbackUrl, clientId, ...(forceLogin ? { forceLogin: true } : {}) }));
}

export const GET = observeRoute('/login', handleGET);
