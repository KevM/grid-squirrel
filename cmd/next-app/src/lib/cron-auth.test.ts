import { createHmac } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logEvent = vi.fn();

vi.mock('./observability', () => ({
  logEvent: (...args: unknown[]) => logEvent(...args),
}));

import { getAuthSecret } from './auth-jwt';
import { authorizeCron } from './cron-auth';

describe('authorizeCron', () => {
  beforeEach(() => {
    logEvent.mockReset();
    vi.stubEnv('CRON_SECRET', 'super-secret-value');
  });

  it('returns null without logging when Authorization matches CRON_SECRET', () => {
    const request = new NextRequest('https://pwusage.fm.rodeo/api/cron/restore-reserve', {
      headers: { authorization: 'Bearer super-secret-value' },
    });

    expect(authorizeCron(request)).toBeNull();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it('returns 401 and logs EU-safe metadata for unauthenticated requests', async () => {
    const request = new NextRequest('https://pwusage.fm.rodeo/api/cron/restore-reserve', {
      headers: {
        'x-forwarded-for': '203.0.113.42, 10.0.0.1',
        'user-agent': 'ProbeBot/1.0',
        'x-vercel-ip-country': 'DE',
        'x-vercel-ip-country-region': 'BE',
      },
    });

    const response = authorizeCron(request);
    expect(response?.status).toBe(401);
    expect(await response?.json()).toEqual({ error: 'Unauthorized' });

    const expectedHash = createHmac('sha256', getAuthSecret())
      .update('cron-source-ip:203.0.113.42', 'utf8')
      .digest('hex')
      .slice(0, 16);

    expect(logEvent).toHaveBeenCalledWith('warn', 'cron.unauthorized', {
      hasAuthHeader: false,
      hasBearerScheme: false,
      cronAuthConfigured: true,
      userAgent: 'ProbeBot/1.0',
      country: 'DE',
      region: 'BE',
      sourceIpHash: expectedHash,
    });
    expect(JSON.stringify(logEvent.mock.calls)).not.toContain('203.0.113.42');
  });

  it('flags hasAuthHeader and hasBearerScheme without logging the header value', () => {
    const request = new NextRequest('https://pwusage.fm.rodeo/api/cron/restore-reserve', {
      headers: { authorization: 'Bearer wrong-token-guess' },
    });

    const response = authorizeCron(request);
    expect(response?.status).toBe(401);
    expect(logEvent).toHaveBeenCalledWith('warn', 'cron.unauthorized', {
      hasAuthHeader: true,
      hasBearerScheme: true,
      cronAuthConfigured: true,
    });
    expect(JSON.stringify(logEvent.mock.calls)).not.toContain('wrong-token-guess');
  });

  it('reports cronAuthConfigured: false when CRON_SECRET is unset', () => {
    vi.stubEnv('CRON_SECRET', '');
    const request = new NextRequest('https://pwusage.fm.rodeo/api/cron/restore-reserve', {
      headers: { authorization: 'Bearer anything' },
    });

    expect(authorizeCron(request)?.status).toBe(401);
    expect(logEvent).toHaveBeenCalledWith('warn', 'cron.unauthorized', {
      hasAuthHeader: true,
      hasBearerScheme: true,
      cronAuthConfigured: false,
    });
  });

  it('still returns 401 and logs when AUTH_SECRET is unavailable in production', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('AUTH_SECRET', '');
    const { authorizeCron: prodAuthorizeCron } = await import('./cron-auth');
    const request = new NextRequest('https://pwusage.fm.rodeo/api/cron/restore-reserve', {
      headers: { 'x-forwarded-for': '198.51.100.7' },
    });

    expect(prodAuthorizeCron(request)?.status).toBe(401);
    expect(logEvent).toHaveBeenCalledWith('warn', 'cron.unauthorized', {
      hasAuthHeader: false,
      hasBearerScheme: false,
      cronAuthConfigured: true,
    });
  });
});
