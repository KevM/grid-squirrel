import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getAuthSecret } from './auth-jwt';
import { logEvent } from './observability';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function clientIp(request: NextRequest): string | undefined {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp || undefined;
}

function hashSourceIp(ip: string): string | undefined {
  try {
    return createHmac('sha256', getAuthSecret())
      .update(`cron-source-ip:${ip}`, 'utf8')
      .digest('hex')
      .slice(0, 16);
  } catch {
    return undefined;
  }
}

function headerValue(request: NextRequest, name: string, maxLength: number): string | undefined {
  const value = request.headers.get(name)?.trim();
  return value ? value.slice(0, maxLength) : undefined;
}

/**
 * Verifies the `Authorization: Bearer <CRON_SECRET>` header for `/api/cron/*` routes.
 * Returns `null` when authorized, or a `401` response after recording safe, non-PII
 * diagnostics (`cron.unauthorized`) to help distinguish drive-by probes from bad-secret
 * attempts and brute-force bursts. Never logs the raw IP or Authorization header value.
 */
export function authorizeCron(request: NextRequest): NextResponse | null {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get('authorization');

  if (cronSecret && authHeader && constantTimeEquals(authHeader, `Bearer ${cronSecret}`)) {
    return null;
  }

  const ip = clientIp(request);
  const sourceIpHash = ip ? hashSourceIp(ip) : undefined;
  const userAgent = headerValue(request, 'user-agent', 200);
  const country = headerValue(request, 'x-vercel-ip-country', 16);
  const region = headerValue(request, 'x-vercel-ip-country-region', 32);

  logEvent('warn', 'cron.unauthorized', {
    hasAuthHeader: Boolean(authHeader),
    hasBearerScheme: Boolean(authHeader && /^Bearer\s+\S+/i.test(authHeader)),
    cronAuthConfigured: Boolean(cronSecret),
    ...(userAgent ? { userAgent } : {}),
    ...(country ? { country } : {}),
    ...(region ? { region } : {}),
    ...(sourceIpHash ? { sourceIpHash } : {}),
  });

  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}
