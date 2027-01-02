import { type NextRequest } from 'next/server';
import { authorizeSiteWrite, json } from '@/app/api/site/[id]/site-write';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { previewTeslaSync, TeslaSyncUnavailableError } from '@/features/rate-plans/server/tesla-tariff-sync-service';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/tesla-sync/preview', async () => {
    const access = await authorizeSiteWrite(req, context, 'required');
    if (access.response) return access.response;
    const { siteId, user } = access;
    try {
      const preview = await withIoDeadline(30_000, () => previewTeslaSync(siteId, user.id));
      return json(preview, 200);
    } catch (error) {
      if (error instanceof TeslaSyncUnavailableError) {
        return json({ error: 'unavailable', reason: error.reason, message: error.message }, 409);
      }
      return json({ error: 'Could not preview Sync to Tesla.', ...errorFields(error) }, 500);
    }
  })(req);
}
