import type { NextRequest } from 'next/server';
import { authorizeSiteWrite, readWriteBody } from './site-write';

export { json } from './site-write';

// Previews also require the signed-in actor and write access.
export async function readRatePlanWrite(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const access = await authorizeSiteWrite(req, context, 'required');
  if (access.response) return access;
  const parsed = await readWriteBody(req, 'optional');
  if (parsed.response) return parsed;
  return { siteId: access.siteId, user: access.user, body: parsed.body, response: undefined };
}
