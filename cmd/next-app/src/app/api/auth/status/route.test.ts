import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolveReauthReason: vi.fn() }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));

import { GET } from './route';
import { afterEach } from 'vitest';

describe('GET /api/auth/status', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllEnvs());

  it('asks for the reason without logging it', async () => {
    mocks.resolveReauthReason.mockResolvedValue(null);
    await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(mocks.resolveReauthReason).toHaveBeenCalledWith({ log: false });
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
});
