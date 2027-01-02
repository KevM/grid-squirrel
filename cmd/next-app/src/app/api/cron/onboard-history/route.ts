import { siteCron } from '../site-cron';
import { onboardSitesHistory } from '@/features/solar/server/history-onboarding-service';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = siteCron(
  'onboard-history',
  'History onboarding unavailable',
  async () => {
    if (siteMembershipEnabled()) await new SiteRepo().repairAllConnections();
    return onboardSitesHistory({ maxTimeMs: 35_000 });
  },
  summary => ({sites: summary.sites}),
);
export const POST = GET;
