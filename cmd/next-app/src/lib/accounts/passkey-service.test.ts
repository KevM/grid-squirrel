import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    generateRegistrationOptions: vi.fn(),
    verifyRegistrationResponse: vi.fn(),
    generateAuthenticationOptions: vi.fn(),
    verifyAuthenticationResponse: vi.fn(),
    repo: {
        MAX_PASSKEYS_PER_ACCOUNT: 20,
        listPasskeys: vi.fn(),
        getPasskey: vi.fn(),
        insertPasskey: vi.fn(),
        recordPasskeyUse: vi.fn(),
        ensureUserHandle: vi.fn(),
        getPasskeyAccountState: vi.fn(),
        createWebAuthnChallenge: vi.fn(),
        consumeWebAuthnChallenge: vi.fn(),
    },
    sendEmail: vi.fn(),
    issueWebSession: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('@simplewebauthn/server', () => ({
    generateRegistrationOptions: mocks.generateRegistrationOptions,
    verifyRegistrationResponse: mocks.verifyRegistrationResponse,
    generateAuthenticationOptions: mocks.generateAuthenticationOptions,
    verifyAuthenticationResponse: mocks.verifyAuthenticationResponse,
}));
vi.mock('@/lib/email/send-email', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('./passkey-repo', () => mocks.repo);
vi.mock('@/lib/web-session', () => ({ issueWebSession: mocks.issueWebSession }));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import {
    beginAuthentication, beginRegistration, finishAuthentication, finishRegistration,
} from './passkey-service';

const response = { id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: {}, clientExtensionResults: {} } as never;
const request = new Request('https://app.example.com/api/auth/passkey/verify', { method: 'POST' });
const stored = { id: 'cred-1', userId: 'u1', publicKey: new Uint8Array([1, 2, 3]), counter: 4, transports: ['internal'], backedUp: true };
const goodAccount = { isActive: true, hasConfirmedEmail: true, email: 'rider@example.com' };

function failedReasons(): string[] {
    return mocks.logEvent.mock.calls
        .filter(call => call[1] === 'auth.passkey.failed')
        .map(call => (call[2] as { reason: string }).reason);
}

describe('passkey service', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.issueWebSession.mockResolvedValue(true);
        mocks.sendEmail.mockResolvedValue({ status: 'sent' });
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.repo.getPasskeyAccountState.mockResolvedValue(goodAccount);
        mocks.repo.createWebAuthnChallenge.mockResolvedValue('11111111-1111-4111-8111-111111111111');
        mocks.repo.consumeWebAuthnChallenge.mockResolvedValue('the-challenge');
        mocks.repo.listPasskeys.mockResolvedValue([stored]);
        mocks.repo.ensureUserHandle.mockResolvedValue(Buffer.alloc(32, 7).toString('base64url'));
        mocks.generateRegistrationOptions.mockResolvedValue({ challenge: 'the-challenge' });
        mocks.generateAuthenticationOptions.mockResolvedValue({ challenge: 'the-challenge' });
        mocks.repo.getPasskey.mockResolvedValue(stored);
        mocks.repo.recordPasskeyUse.mockResolvedValue(true);
        mocks.verifyAuthenticationResponse.mockResolvedValue({ verified: true, authenticationInfo: { newCounter: 5 } });
    });

    describe('registration', () => {
        it('requires a confirmed email', async () => {
            mocks.repo.getPasskeyAccountState.mockResolvedValue({ isActive: true, hasConfirmedEmail: false, email: null });

            expect(await beginRegistration('u1')).toEqual({ status: 'no_confirmed_email' });
            expect(mocks.generateRegistrationOptions).not.toHaveBeenCalled();
            expect(mocks.repo.createWebAuthnChallenge).not.toHaveBeenCalled();
            expect(failedReasons()).toEqual(['no_confirmed_email']);
        });

        it('stops before generating registration options at the account cap', async () => {
            mocks.repo.listPasskeys.mockResolvedValue(Array(20).fill(stored));
            expect(await beginRegistration('u1')).toEqual({ status: 'passkey_limit' });
            expect(mocks.generateRegistrationOptions).not.toHaveBeenCalled();
            expect(mocks.repo.createWebAuthnChallenge).not.toHaveBeenCalled();
        });

        it('asks for a discoverable credential and excludes the existing ones', async () => {
            const result = await beginRegistration('u1');

            expect(result).toMatchObject({ status: 'ok', challengeId: '11111111-1111-4111-8111-111111111111' });
            const options = mocks.generateRegistrationOptions.mock.calls[0][0];
            expect(options).toMatchObject({
                rpName: 'Grid Squirrel',
                rpID: 'app.example.com',
                userName: 'rider@example.com',
                excludeCredentials: [{ id: 'cred-1', transports: ['internal'] }],
                authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
            });
            expect(options.userID).toEqual(new Uint8Array(32).fill(7));
            expect(mocks.repo.createWebAuthnChallenge).toHaveBeenCalledWith({ purpose: 'register', userId: 'u1', challenge: 'the-challenge' });
        });

        it('stores the verified credential and reports it', async () => {
            mocks.verifyRegistrationResponse.mockResolvedValue({
                verified: true,
                registrationInfo: {
                    credential: { id: 'cred-2', publicKey: new Uint8Array([9]), counter: 0, transports: ['usb'] },
                    credentialBackedUp: true,
                },
            });
            const createdAt = new Date();
            mocks.repo.insertPasskey.mockResolvedValue({ id: 'cred-2', createdAt });

            const result = await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response });

            expect(result).toEqual({ status: 'ok', passkey: { id: 'cred-2', createdAt } });
            expect(mocks.repo.consumeWebAuthnChallenge).toHaveBeenCalledWith('c1', 'register', 'u1');
            expect(mocks.verifyRegistrationResponse.mock.calls[0][0]).toMatchObject({
                expectedChallenge: 'the-challenge', expectedOrigin: 'https://app.example.com', expectedRPID: 'app.example.com',
                requireUserVerification: true,
            });
            expect(mocks.repo.insertPasskey).toHaveBeenCalledWith({
                id: 'cred-2', userId: 'u1', sessionVersion: 4, publicKey: new Uint8Array([9]), counter: 0, transports: ['usb'], backedUp: true,
            });
            expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.passkey.registered', expect.any(Object));
            expect(mocks.sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                to: goodAccount.email, category: 'passkey_added',
                text: expect.stringContaining('https://app.example.com/account'),
                html: expect.stringContaining('https://app.example.com/account'),
            }));
            expect(JSON.stringify(mocks.sendEmail.mock.calls)).not.toContain('cred-2');
        });

        it.each(['quota_exceeded', 'failed', 'error'])('keeps the passkey if its notice fails (%s)', async outcome => {
            mocks.verifyRegistrationResponse.mockResolvedValue({
                verified: true, registrationInfo: { credential: stored, credentialBackedUp: true },
            });
            mocks.repo.insertPasskey.mockResolvedValue({ id: stored.id, createdAt: new Date() });
            if (outcome === 'error') mocks.sendEmail.mockRejectedValueOnce(new Error(goodAccount.email));
            else mocks.sendEmail.mockResolvedValueOnce({ status: outcome });

            expect(await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response })).toMatchObject({ status: 'ok' });
            expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'auth.passkey.notice-failed', { outcome });
            expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain(goodAccount.email);
        });

        it('reports the cap if another registration took the last slot', async () => {
            mocks.verifyRegistrationResponse.mockResolvedValue({
                verified: true, registrationInfo: { credential: stored, credentialBackedUp: true },
            });
            mocks.repo.insertPasskey.mockResolvedValue('passkey_limit');
            expect(await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response }))
                .toEqual({ status: 'passkey_limit' });
            expect(mocks.sendEmail).not.toHaveBeenCalled();
            expect(mocks.logEvent).not.toHaveBeenCalled();
        });

        it('a reused challenge is refused', async () => {
            mocks.repo.consumeWebAuthnChallenge.mockResolvedValue(null);

            expect(await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response })).toEqual({ status: 'failed' });
            expect(mocks.verifyRegistrationResponse).not.toHaveBeenCalled();
            expect(failedReasons()).toEqual([]);
            expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.passkey.challenge-rejected', { stage: 'register' });
        });

        it('a failed verification stores nothing', async () => {
            mocks.verifyRegistrationResponse.mockRejectedValue(new Error('bad'));

            expect(await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response })).toEqual({ status: 'failed' });
            expect(mocks.repo.insertPasskey).not.toHaveBeenCalled();
            expect(failedReasons()).toEqual(['verification']);
        });

        it('requires a confirmed email to finish too', async () => {
            mocks.repo.getPasskeyAccountState.mockResolvedValue({ isActive: true, hasConfirmedEmail: false, email: null });

            expect(await finishRegistration({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response })).toEqual({ status: 'no_confirmed_email' });
            expect(mocks.repo.insertPasskey).not.toHaveBeenCalled();
        });
    });

    describe('authentication', () => {
        it('offers no allowCredentials so the browser can autofill', async () => {
            await beginAuthentication();

            const options = mocks.generateAuthenticationOptions.mock.calls[0][0];
            expect(options.rpID).toBe('app.example.com');
            expect(options.userVerification).toBe('required');
            expect(options).not.toHaveProperty('allowCredentials');
            expect(mocks.repo.createWebAuthnChallenge).toHaveBeenCalledWith({ purpose: 'authenticate', userId: null, challenge: 'the-challenge' });
        });

        it('does not report success if the session was revoked during sign-in', async () => {
            mocks.issueWebSession.mockResolvedValueOnce(false);
            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
        });

        it('verify passes exactly the configured RP ID and origin', async () => {
            await finishAuthentication({ challengeId: 'c1', response, request });

            expect(mocks.verifyAuthenticationResponse).toHaveBeenCalledWith({
                response,
                expectedChallenge: 'the-challenge',
                expectedOrigin: 'https://app.example.com',
                expectedRPID: 'app.example.com',
                requireUserVerification: true,
                credential: { id: 'cred-1', publicKey: new Uint8Array([1, 2, 3]), counter: 4, transports: ['internal'] },
            });
            expect(mocks.repo.consumeWebAuthnChallenge).toHaveBeenCalledWith('c1', 'authenticate', null);
        });

        it('never issues a session when the verified passkey was removed during verification', async () => {
            mocks.repo.recordPasskeyUse.mockResolvedValue(false);
            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
            expect(mocks.issueWebSession).not.toHaveBeenCalled();
            expect(failedReasons()).toEqual(['unknown_credential']);
        });

        it('a successful sign-in updates counter and last_used_at, then issues a passkey session', async () => {
            const result = await finishAuthentication({ challengeId: 'c1', response, request });

            expect(result).toEqual({ status: 'ok', userId: 'u1' });
            expect(mocks.repo.recordPasskeyUse).toHaveBeenCalledWith(stored, 5);
            expect(mocks.issueWebSession).toHaveBeenCalledWith('u1', request, 'passkey');
            expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.passkey.signed-in', expect.any(Object));
        });

        it('a reused challenge is refused', async () => {
            mocks.repo.consumeWebAuthnChallenge.mockResolvedValue(null);

            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
            expect(mocks.verifyAuthenticationResponse).not.toHaveBeenCalled();
            expect(mocks.issueWebSession).not.toHaveBeenCalled();
            expect(failedReasons()).toEqual([]);
            expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.passkey.challenge-rejected', { stage: 'authenticate' });
        });

        it('an unknown credential id fails with unknown_credential and issues no session', async () => {
            mocks.repo.getPasskey.mockResolvedValue(null);

            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
            expect(failedReasons()).toEqual(['unknown_credential']);
            expect(mocks.issueWebSession).not.toHaveBeenCalled();
            expect(mocks.repo.recordPasskeyUse).not.toHaveBeenCalled();
        });

        it.each([
            ['throws', () => mocks.verifyAuthenticationResponse.mockRejectedValue(new Error('bad'))],
            ['is not verified', () => mocks.verifyAuthenticationResponse.mockResolvedValue({ verified: false, authenticationInfo: { newCounter: 5 } })],
        ])('a verification that %s issues no session', async (_name, arrange) => {
            arrange();

            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
            expect(failedReasons()).toEqual(['verification']);
            expect(mocks.issueWebSession).not.toHaveBeenCalled();
            expect(mocks.repo.recordPasskeyUse).not.toHaveBeenCalled();
        });

        it.each([
            ['missing', null],
            ['inactive', { isActive: false, hasConfirmedEmail: true, email: 'rider@example.com' }],
            ['without a confirmed email', { isActive: true, hasConfirmedEmail: false, email: null }],
        ])('an account that is %s gets no session', async (_name, account) => {
            mocks.repo.getPasskeyAccountState.mockResolvedValue(account);

            expect(await finishAuthentication({ challengeId: 'c1', response, request })).toEqual({ status: 'failed' });
            expect(failedReasons()).toEqual(['no_confirmed_email']);
            expect(mocks.issueWebSession).not.toHaveBeenCalled();
            expect(mocks.repo.recordPasskeyUse).not.toHaveBeenCalled();
        });

        it('never logs the credential id', async () => {
            await finishAuthentication({ challengeId: 'c1', response, request });
            mocks.repo.getPasskey.mockResolvedValue(null);
            await finishAuthentication({ challengeId: 'c1', response, request });

            expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('cred-1');
        });
    });
});
