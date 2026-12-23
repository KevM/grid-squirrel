import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    type AuthenticationResponseJSON,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
    type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { sendEmail } from '@/lib/email/send-email';
import { buildPasskeyAddedNotice } from './sign-in-email';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { issueWebSession } from '@/lib/web-session';
import {
    consumeWebAuthnChallenge,
    createWebAuthnChallenge,
    ensureUserHandle,
    getPasskey,
    getPasskeyAccountState,
    insertPasskey,
    listPasskeys,
    MAX_PASSKEYS_PER_ACCOUNT,
    recordPasskeyUse,
} from './passkey-repo';
import { webauthnRelyingParty } from './webauthn-config';

type Stage = 'register' | 'authenticate';
type FailureReason = 'unknown_credential' | 'verification' | 'no_confirmed_email';

function relyingParty() {
    const rp = webauthnRelyingParty();
    if (!rp) throw new Error('WEBAUTHN_RP_ID is not set');
    return rp;
}

function logFailure(stage: Stage, reason: FailureReason, userId?: string): void {
    logEvent('warn', 'auth.passkey.failed', { stage, reason, ...(userId ? { account: accountFingerprint(userId) } : {}) });
}

export type BeginRegistrationResult =
    | { status: 'ok'; options: PublicKeyCredentialCreationOptionsJSON; challengeId: string }
    | { status: 'passkey_limit' }
    | { status: 'no_confirmed_email' };

/** Options for adding a passkey. The account needs a confirmed email, which becomes the credential's user name. */
export async function beginRegistration(userId: string): Promise<BeginRegistrationResult> {
    const account = await getPasskeyAccountState(userId);
    if (!account?.isActive || !account.email) {
        logFailure('register', 'no_confirmed_email', userId);
        return { status: 'no_confirmed_email' };
    }
    const rp = relyingParty();
    const [existing, handle] = await Promise.all([listPasskeys(userId), ensureUserHandle(userId)]);
    if (existing.length >= MAX_PASSKEYS_PER_ACCOUNT) return { status: 'passkey_limit' };
    const options = await generateRegistrationOptions({
        rpName: rp.rpName,
        rpID: rp.rpId,
        userName: account.email,
        userID: new Uint8Array(Buffer.from(handle, 'base64url')),
        excludeCredentials: existing.map(passkey => ({ id: passkey.id, transports: passkey.transports })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    const challengeId = await createWebAuthnChallenge({ purpose: 'register', userId, challenge: options.challenge });
    return { status: 'ok', options, challengeId };
}

export type FinishRegistrationResult =
    | { status: 'ok'; passkey: { id: string; createdAt: Date } }
    | { status: 'passkey_limit' }
    | { status: 'no_confirmed_email' }
    | { status: 'failed' };

export async function finishRegistration(input: {
    userId: string;
    sessionVersion: number;
    challengeId: string;
    response: RegistrationResponseJSON;
}): Promise<FinishRegistrationResult> {
    const { userId } = input;
    const account = await getPasskeyAccountState(userId);
    if (!account?.isActive || !account.email) {
        logFailure('register', 'no_confirmed_email', userId);
        return { status: 'no_confirmed_email' };
    }
    const challenge = await consumeWebAuthnChallenge(input.challengeId, 'register', userId);
    if (!challenge) {
        logEvent('info', 'auth.passkey.challenge-rejected', { stage: 'register' });
        return { status: 'failed' };
    }
    const rp = relyingParty();
    let verified;
    try {
        verified = await verifyRegistrationResponse({
            response: input.response,
            expectedChallenge: challenge,
            expectedOrigin: rp.origin,
            expectedRPID: rp.rpId,
            requireUserVerification: true,
        });
    } catch {
        logFailure('register', 'verification', userId);
        return { status: 'failed' };
    }
    if (!verified.verified) {
        logFailure('register', 'verification', userId);
        return { status: 'failed' };
    }
    const { credential, credentialBackedUp } = verified.registrationInfo;
    const stored = await insertPasskey({
        id: credential.id,
        userId,
        sessionVersion: input.sessionVersion,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports,
        backedUp: credentialBackedUp,
    });
    if (stored === 'passkey_limit') return { status: 'passkey_limit' };
    if (!stored) {
        // The credential already exists, the account became unavailable or the session was revoked.
        logFailure('register', 'verification', userId);
        return { status: 'failed' };
    }
    logEvent('info', 'auth.passkey.registered', { account: accountFingerprint(userId) });
    // Registration has committed. A delivery failure must not prompt a second registration.
    try {
        const result = await sendEmail({
            to: account.email, category: 'passkey_added', ...buildPasskeyAddedNotice(rp.origin),
        });
        if (result.status === 'failed' || result.status === 'quota_exceeded') {
            logEvent('warn', 'auth.passkey.notice-failed', { outcome: result.status });
        }
    } catch {
        logEvent('warn', 'auth.passkey.notice-failed', { outcome: 'error' });
    }
    return { status: 'ok', passkey: stored };
}

/** Options for signing in. No allowCredentials: the passkeys are discoverable, so the browser can autofill. */
export async function beginAuthentication(): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; challengeId: string }> {
    const options = await generateAuthenticationOptions({ rpID: relyingParty().rpId, userVerification: 'required' });
    const challengeId = await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: options.challenge });
    return { options, challengeId };
}

export type FinishAuthenticationResult = { status: 'ok'; userId: string } | { status: 'failed' };

/**
 * Verifies a sign-in and starts the session. Every failure looks the same to the caller; the real
 * reason is only in the log. The account is checked after the signature, so an unusable account
 * (inactive, or its email unconfirmed) never gets a session from a valid passkey.
 */
export async function finishAuthentication(input: {
    challengeId: string;
    response: AuthenticationResponseJSON;
    request: Request;
}): Promise<FinishAuthenticationResult> {
    const challenge = await consumeWebAuthnChallenge(input.challengeId, 'authenticate', null);
    if (!challenge) {
        logEvent('info', 'auth.passkey.challenge-rejected', { stage: 'authenticate' });
        return { status: 'failed' };
    }
    const passkey = await getPasskey(input.response.id);
    if (!passkey) {
        logFailure('authenticate', 'unknown_credential');
        return { status: 'failed' };
    }
    const rp = relyingParty();
    let verified;
    try {
        verified = await verifyAuthenticationResponse({
            response: input.response,
            expectedChallenge: challenge,
            expectedOrigin: rp.origin,
            expectedRPID: rp.rpId,
            requireUserVerification: true,
            credential: { id: passkey.id, publicKey: passkey.publicKey, counter: passkey.counter, transports: passkey.transports },
        });
    } catch {
        logFailure('authenticate', 'verification', passkey.userId);
        return { status: 'failed' };
    }
    if (!verified.verified) {
        logFailure('authenticate', 'verification', passkey.userId);
        return { status: 'failed' };
    }
    const account = await getPasskeyAccountState(passkey.userId);
    if (!account?.isActive || !account.hasConfirmedEmail) {
        logFailure('authenticate', 'no_confirmed_email', passkey.userId);
        return { status: 'failed' };
    }
    if (!await recordPasskeyUse(passkey, verified.authenticationInfo.newCounter)) {
        logFailure('authenticate', 'unknown_credential');
        return { status: 'failed' };
    }
    if (!await issueWebSession(passkey.userId, input.request, 'passkey')) return { status: 'failed' };
    logEvent('info', 'auth.passkey.signed-in', { account: accountFingerprint(passkey.userId) });
    return { status: 'ok', userId: passkey.userId };
}
