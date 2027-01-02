import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { json, readRatePlanWrite } from '@/app/api/site/[id]/rate-plan-request';
import { commitTeslaSync } from '@/features/rate-plans/server/tesla-tariff-sync-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function fingerprintFrom(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const fingerprint = (body as { fingerprint?: unknown }).fingerprint;
  return typeof fingerprint === 'string' && fingerprint.length > 0 ? fingerprint : null;
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/tesla-sync', async () => {
    const request = await readRatePlanWrite(req, context);
    if (request.response) return request.response;
    const { siteId, user, body } = request;
    const fingerprint = fingerprintFrom(body);
    if (fingerprint === null) {
      return json({ error: 'Invalid request body.' }, 400);
    }
    try {
      const result = await withIoDeadline(50_000, () => commitTeslaSync(siteId, user.id, fingerprint));
      return json(result, 200);
    } catch (error) {
      return json({ error: 'Could not sync to Tesla.', ...errorFields(error) }, 500);
    }
  })(req);
}
