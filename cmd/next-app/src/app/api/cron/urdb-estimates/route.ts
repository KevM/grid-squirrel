import { siteCron } from '../site-cron';
import { runUrdbEstimatesCron } from '@/features/rate-plans/server/urdb/estimate-job';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = siteCron(
  'urdb-estimates',
  'Utility rate estimates unavailable',
  () => runUrdbEstimatesCron({ maxTimeMs: 40_000, maxSites: 5 }),
  summary => ({sites: summary.sites}),
);
