import { siteCron } from '../site-cron';
import { refreshDueSolarForecasts } from '@/features/solar/server/solar-forecast-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = siteCron(
  'solar-forecasts',
  'Solar forecasts unavailable',
  () => refreshDueSolarForecasts({ maxTimeMs: 40_000, maxSites: 10 }),
  summary => ({refreshed: summary.refreshed, sites: summary.sites}),
);
export const POST = GET;
