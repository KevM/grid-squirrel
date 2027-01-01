import { NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { onboardSitesHistory } from '@/features/solar/server/history-onboarding-service';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, flushLogEvents, logEvent, observeRoute, setLogContext } from '@/lib/observability';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

const HARD_DEADLINE_MS = 50_000;

async function handleCron(request: NextRequest) {
  const unauthorized = authorizeCron(request);
  if (unauthorized) return unauthorized;

  try {
    logEvent('info', 'cron.onboard-history.started');
    flushLogEvents();
    const summary = await withIoDeadline(HARD_DEADLINE_MS, async () => {
      if (siteMembershipEnabled()) {
        await new SiteRepo().repairAllConnections();
      }
      return onboardSitesHistory({ maxTimeMs: 35_000 });
    });
    setLogContext({ siteIds: summary.sites.map(site => site.siteId) });
    logEvent('info', 'cron.onboard-history.completed', {
      checked: summary.checked,
      ...(summary.stopped ? { stopped: summary.stopped } : {}),
      sites: summary.sites,
    });
    flushLogEvents();
    return NextResponse.json({ success: true, ...summary });
  } catch (error) {
    logEvent('error', 'cron.onboard-history.failed', { error: errorFields(error) });
    flushLogEvents();
    return NextResponse.json({ error: 'History onboarding unavailable' }, { status: 503 });
  }
}

export const GET = observeRoute('/api/cron/onboard-history', handleCron);
export const POST = observeRoute('/api/cron/onboard-history', handleCron);
