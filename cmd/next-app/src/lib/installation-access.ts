import { mappedHomeGuard } from '@/lib/home-membership-access';
import { PAUSED_SITE_IDS } from '@/lib/history-archive/paused-alias';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';

// For installed integrations only. The outer query joins the original account
// as u and the site as s, and must require an active account.
export function installationAccessSql(): string {
  const access = siteMembershipEnabled()
    ? `EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = u.id
        AND m.access_suspended_at IS NULL ${mappedHomeGuard('m')})`
    : 's.user_id = u.id AND NOT EXISTS (SELECT 1 FROM "SiteMember" blocked WHERE blocked.site_id = s.id AND blocked.user_id = u.id AND blocked.access_suspended_at IS NOT NULL)';
  return `(${access}) AND s.id NOT IN (${PAUSED_SITE_IDS})`;
}
