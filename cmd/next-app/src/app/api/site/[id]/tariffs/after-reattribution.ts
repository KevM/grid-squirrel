import { after } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { flushLogEvents } from '@/lib/observability';
import { REATTRIBUTION_AFTER_MAX_TIME_MS, runSiteReattribution } from '@/features/rate-plans/server/tariff-reattribution';

// Writes queue work in their own transaction. Only kick the worker after commit.
export function scheduleReattribution(siteId: string) {
  after(async () => {
    try {
      await withIoDeadline(10_000, () =>
        runSiteReattribution({ siteId, trigger: 'after', maxTimeMs: REATTRIBUTION_AFTER_MAX_TIME_MS })
      );
    } finally {
      flushLogEvents();
    }
  });
}
