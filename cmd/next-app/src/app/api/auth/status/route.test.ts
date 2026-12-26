import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolveReauthReason: vi.fn(), isUserAdmin: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ isUserAdmin: mocks.isUserAdmin }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));

import { GET } from './route';
import { afterEach } from 'vitest';

describe('GET /api/auth/status', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['development', true, 'on'],
    ['development', false, null],
    ['production', true, null],
  ] as const)('limits the guide link in %s with admin=%s', async (env, admin, expected) => {
    vi.stubEnv('NODE_ENV', env);
    mocks.resolveReauthReason.mockResolvedValue(null);
    mocks.isUserAdmin.mockResolvedValue(admin);
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.headers.get('X-Style-Guide')).toBe(expected);
    if (env === 'production') expect(mocks.isUserAdmin).not.toHaveBeenCalled();
  });

  it('asks for the reason without logging it', async () => {
    mocks.resolveReauthReason.mockResolvedValue(null);
    await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(mocks.resolveReauthReason).toHaveBeenCalledWith({ log: false, allowHomeRead: true });
  });

  it.each([
    ['on', true],
    ['off', false],
  ])('with the switch %s the 409 reconnect body %s a reason', async (setting, hasReason) => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', setting);
    mocks.resolveReauthReason.mockResolvedValue('tesla-reconnect');
    const body = await (await GET(new Request('https://pwusage.test/api/auth/status'))).json();
    expect('reason' in body).toBe(hasReason);
    expect(body.code).toBe('TESLA_CONNECTION_REQUIRED');
  });

  it('returns 204 when no reauthentication is needed', async () => {
    mocks.resolveReauthReason.mockResolvedValue(null);
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(204);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it.each(['signed-out', 'session-expired'] as const)('returns 401 for %s', async reason => {
    mocks.resolveReauthReason.mockResolvedValue(reason);
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized', reason });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('returns 409 when Tesla must be reconnected', async () => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    mocks.resolveReauthReason.mockResolvedValue('tesla-reconnect');
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED', reason: 'tesla-reconnect' });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('returns 409 EMAIL_CONFIRMATION_REQUIRED for an unconfirmed email', async () => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    mocks.resolveReauthReason.mockResolvedValue('email-unconfirmed');
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'EMAIL_CONFIRMATION_REQUIRED', reason: 'email-unconfirmed' });
  });

  it('returns 409 TESLA_CONNECTION_REQUIRED with reason tesla-connect', async () => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    mocks.resolveReauthReason.mockResolvedValue('tesla-connect');
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'TESLA_CONNECTION_REQUIRED', reason: 'tesla-connect' });
  });

  it.each(['signed-out', 'session-expired'] as const)('adds passkeys to the %s body when the switch is on', async reason => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubEnv('WEBAUTHN_RP_ID', 'beta.gridsquirrel.app');
    mocks.resolveReauthReason.mockResolvedValue(reason);
    const onHost = await GET(new Request('https://beta.gridsquirrel.app/api/auth/status', { headers: { host: 'beta.gridsquirrel.app' } }));
    expect(await onHost.json()).toEqual({ error: 'Unauthorized', reason, passkeys: true });
    const otherHost = await GET(new Request('https://pwusagebeta.fm.rodeo/api/auth/status', { headers: { host: 'pwusagebeta.fm.rodeo' } }));
    expect(await otherHost.json()).toEqual({ error: 'Unauthorized', reason, passkeys: false });
  });

  it('keeps the switch-off signed-out body unchanged', async () => {
    mocks.resolveReauthReason.mockResolvedValue('signed-out');
    const body = await (await GET(new Request('https://pwusage.test/api/auth/status'))).json();
    expect(body).toEqual({ error: 'Unauthorized', reason: 'signed-out' });
  });

  it('marks every status response with X-Accounts-Sign-In when the switch is on', async () => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    const cases = [null, 'signed-out', 'session-expired', 'email-unconfirmed', 'tesla-connect', 'tesla-reconnect'] as const;
    for (const reason of cases) {
      mocks.resolveReauthReason.mockResolvedValue(reason);
      const response = await GET(new Request('https://pwusage.test/api/auth/status'));
      expect(response.headers.get('X-Accounts-Sign-In')).toBe('on');
    }
  });

  it('sends no X-Accounts-Sign-In header when the switch is off', async () => {
    for (const reason of [null, 'signed-out', 'tesla-reconnect'] as const) {
      mocks.resolveReauthReason.mockResolvedValue(reason);
      const response = await GET(new Request('https://pwusage.test/api/auth/status'));
      expect(response.headers.has('X-Accounts-Sign-In')).toBe(false);
    }
  });
});
