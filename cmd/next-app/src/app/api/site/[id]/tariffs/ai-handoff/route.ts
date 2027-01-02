import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { errorFields, observeRoute, setLogContext } from '@/lib/observability';
import { IOS_APP_VERSION_HEADER } from '@/lib/ios-app-version';
import {
  AI_HANDOFF_FILENAME,
  AI_HANDOFF_SCHEMA,
  LEGACY_AI_HANDOFF_SCHEMA,
} from '@/features/rate-plans/contracts/ai-handoff';
import { buildRatePlanAiHandoffMarkdown } from '@/features/rate-plans/presentation/ai-handoff-markdown';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/ai-handoff', async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }
    try {
      const timeline = await timelineOps.getTimeline(siteId, user.id);
      // Older iOS builds validate the original identifier locally before previewing.
      const legacyIos = req.headers.has(IOS_APP_VERSION_HEADER) && req.nextUrl.searchParams.get('schema') !== AI_HANDOFF_SCHEMA;
      const markdown = buildRatePlanAiHandoffMarkdown(
        timeline, undefined, legacyIos ? LEGACY_AI_HANDOFF_SCHEMA : AI_HANDOFF_SCHEMA
      );
      return json({ markdown, filename: AI_HANDOFF_FILENAME }, 200);
    } catch (error) {
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not export rate plans.', ...errorFields(error) }, 500);
    }
  })(req);
}
