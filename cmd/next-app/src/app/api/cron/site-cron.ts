import { type NextRequest, NextResponse } from 'next/server';
import { authorizeCron } from '@/lib/cron-auth';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, flushLogEvents, logEvent, observeRoute, setLogContext } from '@/lib/observability';

interface SiteSummary {
  checked: number;
  sites: readonly { siteId: string }[];
  stopped?: unknown;
}

/** Each job owns its soft budget and chooses the site fields safe to log. */
export function siteCron<T extends SiteSummary>(
  name: string,
  unavailable: string,
  run: () => Promise<T>,
  completion: (summary: T) => Record<string, unknown>,
) {
  return observeRoute(`/api/cron/${name}`, async (request: NextRequest) => {
    const unauthorized = authorizeCron(request);
    if (unauthorized) return unauthorized;
    try {
      logEvent('info', `cron.${name}.started`);
      flushLogEvents();
      const summary = await withIoDeadline(50_000, run);
      setLogContext({ siteIds: summary.sites.map(site => site.siteId) });
      logEvent('info', `cron.${name}.completed`, {
        checked: summary.checked,
        ...(summary.stopped ? { stopped: summary.stopped } : {}),
        ...completion(summary),
      });
      flushLogEvents();
      return NextResponse.json({ success: true, ...summary });
    } catch (error) {
      logEvent('error', `cron.${name}.failed`, { error: errorFields(error) });
      flushLogEvents();
      return NextResponse.json({ error: unavailable }, { status: 503 });
    }
  });
}
