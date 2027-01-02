import { siteCron } from '../site-cron';
import { REATTRIBUTION_MAX_TIME_MS, runPendingReattributionsCron } from '@/features/rate-plans/server/tariff-reattribution';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = siteCron(
  'reattribute-tariffs',
  'Tariff re-attribution unavailable',
  () => runPendingReattributionsCron({ maxTimeMs: REATTRIBUTION_MAX_TIME_MS }),
  summary => ({
    sites: summary.sites.map(({ siteId, outcome, processedDays, updatedDays }) => ({
      siteId, outcome, processedDays, updatedDays,
    })),
  }),
);
