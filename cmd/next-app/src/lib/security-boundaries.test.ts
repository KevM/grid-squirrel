import { decideProviderConnect } from './accounts/provider-connect';
import { afterEach, expect, it, vi } from 'vitest';
import { getContinuingSession, hasValidSession, isUserAdmin, verifySiteAccess } from './auth-checks';
import { withRequestContext } from './request-context';
import { finishAuthentication } from './accounts/passkey-service';
import { startEmailChallenge } from './accounts/email-sign-in-service';
import { logEvent } from './observability';

const fake = vi.hoisted(() => ({
    revoked: vi.fn(), state: vi.fn(), sites: vi.fn(), issue: vi.fn(),
    verify: vi.fn(), record: vi.fn(), send: vi.fn(), limit: vi.fn(), create: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: () => ({ get: () => ({ value: 'fiction' }) }) }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@axiomhq/js', () => ({ AxiomWithoutBatching: class {} }));
vi.mock('./auth-secret', () => ({ getAuthSecret: vi.fn() }));
vi.mock('./auth-jwt', async importOriginal => ({
    ...await importOriginal<typeof import('./auth-jwt')>(),
    verifySiteToken: () => ({
        sub: 'river', sid: 'browser', sv: 2, orig_iat: Math.floor(Date.now() / 1000), roles: ['admin'], sites: ['former'],
    }),
}));
vi.mock('./session-revocation-repo', () => ({ isSessionRevoked: fake.revoked }));
vi.mock('./user-repo', () => ({ UserRepo: class { getAuthState = fake.state; } }));
vi.mock('./site-repo', () => ({ SiteRepo: class { getSiteSummariesForUser = fake.sites; } }));
vi.mock('./web-session', () => ({ issueWebSession: fake.issue }));
vi.mock('@simplewebauthn/server', () => ({ verifyAuthenticationResponse: fake.verify }));
vi.mock('./accounts/passkey-repo', () => ({
    consumeWebAuthnChallenge: () => 'fiction',
    getPasskey: () => ({ userId: 'river', id: 'fiction', counter: 0 }),
    getPasskeyAccountState: () => ({ isActive: true, hasConfirmedEmail: true }),
    recordPasskeyUse: fake.record,
}));
vi.mock('./email/send-email', () => ({ sendEmail: fake.send }));
vi.mock('./email/email-config', () => ({ normalizeEmailAddress: (address: string) => address }));
vi.mock('./auth-rate-limit', () => ({ checkAuthRateLimit: fake.limit }));
vi.mock('./accounts/email-challenge-repo', () => ({ createEmailChallenge: fake.create }));

afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
});

const active = { isActive: true, sessionVersion: 2, roles: [] };

it('drops former membership and admin claims and rechecks membership on the next request', async () => {
    fake.state.mockResolvedValue(active);
    fake.revoked.mockResolvedValue(false);
    fake.sites.mockResolvedValueOnce([{ id: 'shared' }]).mockResolvedValue([]);
    await withRequestContext(async () => {
        expect(await verifySiteAccess('shared')).toBe(true);
        expect(await verifySiteAccess('former')).toBe(false);
        expect(await isUserAdmin()).toBe(false);
    });
    expect(await withRequestContext(() => verifySiteAccess('shared'))).toBe(false);
});

it('isolates overlapping requests when a session is revoked between authorization reads', async () => {
    fake.state.mockResolvedValue({ ...active, roles: ['admin'] });
    fake.sites.mockResolvedValue([{ id: 'shared' }]);
    fake.revoked.mockResolvedValueOnce(false).mockResolvedValue(true);

    const checkAccess = () => withRequestContext(async () => ({
        admin: await isUserAdmin(),
        member: await verifySiteAccess('shared'),
        continuing: (await getContinuingSession()) !== null,
    }));

    const results = await Promise.all([checkAccess(), checkAccess()]);
    expect(results).toContainEqual({ admin: true, member: true, continuing: true });
    expect(results).toContainEqual({ admin: false, member: false, continuing: false });
    expect(fake.revoked.mock.calls.length).toBe(2);
    expect(fake.sites.mock.calls.length).toBe(1);
});

it.each([
    ['individual logout', true, active],
    ['global logout', false, { ...active, sessionVersion: 3 }],
    ['disabled account', false, { ...active, isActive: false }],
] as const)('denies site and continuation after %s', async (_, revoked, state) => {
    fake.revoked.mockResolvedValue(revoked);
    fake.state.mockResolvedValue({ ...state, roles: ['admin'] });
    await withRequestContext(async () => {
        expect(await hasValidSession()).toBe(false);
        expect(await verifySiteAccess('former')).toBe(false);
        expect(await getContinuingSession() === null).toBe(true);
    });
    expect(fake.sites.mock.calls.length).toBe(0);
});

const marker = 'fictional-private-field';

it('keeps verifier exceptions out of diagnostics and stops before recording use or issuing a session', async () => {
    vi.stubEnv('WEBAUTHN_RP_ID', 'home.example.invalid');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fake.verify.mockRejectedValue(new Error(marker));
    const result = await finishAuthentication({
        challengeId: 'fiction', response: { id: 'fiction' } as never,
        request: new Request('https://home.example.invalid'),
    });
    expect(result.status).toBe('failed');
    expect(fake.verify.mock.calls.length).toBe(1);
    expect(fake.record.mock.calls.length + fake.issue.mock.calls.length).toBe(0);
    expect(warn.mock.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(warn.mock.calls).includes(marker)).toBe(false);
});

const recovery = {
    purpose: 'sign_in', email: marker + '@example.invalid', ip: '192.0.2.8', appUrl: 'https://home.example.invalid',
} as const;

it('creates no recovery proof and sends nothing when address limits are unavailable', async () => {
    fake.limit.mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: false, reason: 'unavailable' });
    expect((await startEmailChallenge(recovery)).status).toBe('unavailable');
    expect(fake.create.mock.calls.length + fake.send.mock.calls.length).toBe(0);
});

it.each(['sent', 'suppressed', 'failed'])('keeps recovery responses uniform for %s mail', async status => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    fake.limit.mockResolvedValue({ allowed: true });
    fake.create.mockResolvedValue({ challengeId: 'fiction', linkToken: marker, code: marker });
    fake.send.mockResolvedValue({ status });
    const result = await startEmailChallenge(recovery);
    expect(fake.send.mock.calls.length).toBe(1);
    expect(result.status).toBe('sent');
    expect(Object.keys(result).sort().join(',')).toBe('challengeId,status');
    expect(info.mock.calls.length).toBe(1);
    expect(JSON.stringify([result, info.mock.calls]).includes(marker)).toBe(false);
});

it('redacts nested fields and bearer text while retaining a safe diagnostic', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    logEvent('info', 'fixture', {
        attempts: [{ Email: marker, headers: { cookie: marker }, refreshToken: marker, note: 'Bearer ' + marker }],
        error: Object.assign(new Error(marker), { cause: new Error(marker), status: 429 }),
    });
    const output = JSON.stringify(info.mock.calls);
    expect(output.includes(marker)).toBe(false);
    expect(output.includes('[redacted]')).toBe(true);
    expect(output.includes('"status":429')).toBe(true);
});

it('refuses a connection owned by another confirmed account without disclosing the full address', () => {
    const account = { id: 'river', isActive: true, isEmpty: true, confirmedEmail: null };
    const decision = decideProviderConnect(account, { ...account, id: 'lake', confirmedEmail: recovery.email });
    expect(decision.kind === 'refuse' && decision.reason === 'owned_by_confirmed_account').toBe(true);
    expect(JSON.stringify(decision).includes(marker)).toBe(false);
});

it('does not fold a populated account into a different unconfirmed account', () => {
    const account = { id: 'river', isActive: true, isEmpty: false, confirmedEmail: null };
    const decision = decideProviderConnect(account, { ...account, id: 'lake' });
    expect(decision.kind === 'refuse' && decision.reason === 'signed_in_account_not_empty').toBe(true);
});
