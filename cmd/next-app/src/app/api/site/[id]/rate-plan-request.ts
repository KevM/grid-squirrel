import { type NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

// Preview requests also require write access. Check origin before resolving identity or reading JSON.
export async function readRatePlanWrite(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (isCrossOriginRequest(req)) {
    return { response: json({ error: 'Cross-origin requests are not allowed' }, 403) };
  }
  const { id: siteId } = await context.params;
  setLogContext({ siteId });
  const user = await getCurrentUser();
  if (!user || !(await verifySiteAccess(siteId))) {
    return { response: json({ error: 'Unauthorized' }, 401) };
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { response: json({ error: 'Invalid request body.' }, 400) };
  }
  return { siteId, user, body };
}
