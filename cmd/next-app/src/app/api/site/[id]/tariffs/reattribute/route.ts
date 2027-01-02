import { type NextRequest } from 'next/server';
import { authorizeSiteWrite, json } from '@/app/api/site/[id]/site-write';
import { pool } from '@/lib/db';
import { scheduleReattribution } from '../after-reattribution';
import { errorFields, observeRoute } from '@/lib/observability';
import {
  enqueueTariffReattribution,
} from '@/features/rate-plans/server/tariff-reattribution';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { siteLocalDateString } from '@/lib/calendar-day';
import { REATTRIBUTION_HISTORY_START, TariffValidationError, validateEffectiveDates } from '@/features/rate-plans/domain/tariff-timeline';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/reattribute', async () => {
    const access = await authorizeSiteWrite(req, context, 'required');
    if (access.response) return access.response;
    const { siteId, user } = access;
    try {
      let body: { fromDate?: string; toDate?: string | null } = {};
      try {
        body = (await req.json()) as { fromDate?: string; toDate?: string | null };
      } catch {
        // Optional body for retry requests
      }

      const siteRes = await pool.query<{ timezone: string }>('SELECT timezone FROM "Site" WHERE id = $1', [siteId]);
      if (!siteRes.rows[0]) {
        throw new TariffNotFoundError('Site not found');
      }
      const today = siteLocalDateString(new Date(), siteRes.rows[0].timezone || 'UTC');

      let fromDate = body.fromDate;
      let toDate = body.toDate ?? null;
      if (fromDate) {
        validateEffectiveDates(fromDate, toDate, today);
      } else {
        const existingRes = await pool.query<{ from_date: string; to_date: string | null }>(
          'SELECT from_date::text, to_date::text FROM "SiteTariffReattribution" WHERE site_id = $1',
          [siteId]
        );
        fromDate = existingRes.rows[0]?.from_date ?? REATTRIBUTION_HISTORY_START;
        toDate = existingRes.rows[0]?.to_date ?? null;
      }

      const reattribution = await enqueueTariffReattribution({
        siteId,
        fromDate,
        toDate,
        requestedByUserId: user.id,
        trigger: 'retry',
      });
      scheduleReattribution(siteId);

      const timeline = await timelineOps.getTimeline(siteId, user.id);
      return jsonWithETag({ ...timeline, reattribution });
    } catch (error) {
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not start historical recalculation.', ...errorFields(error) }, 500);
    }
  })(req);
}
