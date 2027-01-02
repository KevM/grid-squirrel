import { type NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { isCrossOriginRequest } from '@/lib/request-security';
import { setLogContext } from '@/lib/observability';

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0', ...headers } });

type Context = { params: Promise<{ id: string }> };
type Denied = { response: NextResponse };
type Allowed = { siteId: string; response?: never };

export function authorizeSiteWrite(req: NextRequest, context: Context): Promise<Denied | Allowed>;
export function authorizeSiteWrite(req: NextRequest, context: Context, actor: 'required'):
  Promise<Denied | (Allowed & { user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>> })>;
export async function authorizeSiteWrite(req: NextRequest, context: Context, actor?: 'required') {
  if (isCrossOriginRequest(req)) return { response: json({ error: 'Cross-origin requests are not allowed' }, 403) };
  const { id: siteId } = await context.params;
  setLogContext({ siteId });
  const user = actor ? await getCurrentUser() : null;
  if ((actor && !user) || !(await verifySiteAccess(siteId))) {
    return { response: json({ error: 'Unauthorized' }, 401) };
  }
  return { siteId, user };
}

export async function readWriteBody(req: NextRequest, contentType: 'require-json' | 'optional') {
  if (contentType === 'require-json' && !req.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    return { response: json({ error: 'Content-Type must be application/json' }, 415) };
  }
  try {
    const body: unknown = await req.json();
    return { body };
  } catch {
    return { response: json({ error: 'Invalid request body.' }, 400) };
  }
}
