import { authorizeSiteWrite, json } from '../../site-write';
import { type NextRequest } from 'next/server';
import { pool } from '@/lib/db';
import type { HistoryAccessBody } from '@/features/full-history/contracts/history-access-contract';
import { optInFullHistory } from '@/features/full-history/server/opt-in';
import { observeRoute } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';

/** Opts the site into its full history (when available) and returns the resulting access state. */
export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/history/opt-in', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const body: HistoryAccessBody = { version: 1, access: await optInFullHistory(pool, siteId, new Date()) };
    return json(body);
  })(req);
}
