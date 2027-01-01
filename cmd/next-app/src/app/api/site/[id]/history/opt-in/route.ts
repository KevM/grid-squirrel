import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { pool } from '@/lib/db';
import type { HistoryAccessBody } from '@/features/full-history/contracts/history-access-contract';
import { optInFullHistory } from '@/features/full-history/server/opt-in';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store, max-age=0' },
  });

/** Opts the site into its full history (when available) and returns the resulting access state. */
export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/history/opt-in', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    if (!(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const body: HistoryAccessBody = { version: 1, access: await optInFullHistory(pool, siteId, new Date()) };
    return json(body);
  })(req);
}
