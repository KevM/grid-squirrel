import { PAUSED_SITE_IDS } from './history-archive/paused-alias';

// Both statements use m (membership), s (site) and u (account). Filter before
// the batch limit, then recheck under the user and site locks. A new owner on
// the same hardware counts as a survivor even if Tesla assigned another site ID.
export const expiredMembership = `
    m.last_seen_in_tesla_at < now() - interval '14 days'
    AND m.access_suspended_at IS NULL AND m.site_id NOT IN (${PAUSED_SITE_IDS})
    AND u.auth_lost_at < now() - interval '14 days'
    AND (u.is_active IS NOT TRUE OR NULLIF(u.refresh_token, '') IS NULL
         OR u.auth_status = 'revoked'
         OR u.tesla_refresh_state IN ('uncertain', 'reconnect_required'))
    AND EXISTS (SELECT 1 FROM "Site" other_site
        JOIN "SiteMember" other ON other.site_id = other_site.id
        JOIN "User" survivor ON survivor.id = other.user_id
        WHERE (other_site.id = m.site_id
               OR (s.tesla_hardware_id IS NOT NULL AND other_site.tesla_hardware_id = s.tesla_hardware_id))
          AND other.user_id <> m.user_id AND other.access_suspended_at IS NULL
          AND other.last_seen_in_tesla_at >= now() - interval '2 days'
          AND survivor.is_active = true AND NULLIF(survivor.refresh_token, '') IS NOT NULL
          AND survivor.auth_status IS DISTINCT FROM 'revoked'
          AND survivor.tesla_refresh_state IS DISTINCT FROM 'uncertain'
          AND survivor.tesla_refresh_state IS DISTINCT FROM 'reconnect_required')`;
