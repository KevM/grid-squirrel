import { PAUSED_SITE_IDS } from '../history-archive/paused-alias';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';

// The caller supplies the Site alias s and a fixed SQL expression for the actor.
export function memberSql(actor: '$1' | '$2' | '$3' | 'g.customer_id' = '$1') {
    const member = siteMembershipEnabled()
        ? `EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = ${actor})`
        : `s.user_id = ${actor}`;
    return `${member} AND s.id NOT IN (${PAUSED_SITE_IDS})
        AND NOT EXISTS (SELECT 1 FROM "SiteMember" denied WHERE denied.site_id = s.id
            AND denied.user_id = ${actor} AND denied.access_suspended_at IS NOT NULL)`;
}
