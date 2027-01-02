import type { PoolClient } from 'pg';
import { recordErasure, transferTombstones } from '@/lib/history-archive/erasure';

export async function removePersonalData(client: PoolClient, userId: string) {
    await client.query('DELETE FROM "MobileLoginHandoff" WHERE user_id = $1', [userId]);
    // Everything this user installed, whatever their current memberships: the installation
    // token works without the account, so it must not outlive it.
    await client.query('DELETE FROM "TrmnlInstallation" WHERE installed_by_user_id = $1', [userId]);
    // Legacy attributed places may predate the membership constraint. Remove
    // them even on former homes, leaving unattributed and other members’ places alone.
    await client.query('DELETE FROM "SiteIgnoredLocation" WHERE created_by_user_id = $1', [userId]);
    // Calendars this user subscribed, on every site: the secret .ics URL is theirs, so it goes
    // with them even when a shared site stays. Their trip forecasts cascade.
    // Other calendars on those sites may have trips chained through the removed stops: clear their
    // "parsed today" so the next sync re-reads them and re-plans the site.
    await client.query(
        `UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL
         WHERE created_by_user_id IS DISTINCT FROM $1
           AND site_id IN (SELECT site_id FROM "SiteCalendarSubscription" WHERE created_by_user_id = $1)`,
        [userId],
    );
    await client.query('DELETE FROM "SiteCalendarSubscription" WHERE created_by_user_id = $1', [userId]);
}

export async function removeMemberships(client: PoolClient, userId: string, deletedSiteIds: string[]) {
    // Capture current Tesla membership aliases before removing the last member.
    if (deletedSiteIds.length > 0) await recordErasure(client, deletedSiteIds);
    await client.query(
        'DELETE FROM "SiteMember" WHERE user_id = $1',
        [userId],
    );

    if (deletedSiteIds.length > 0) {
        // EnergyDaySummary has NO ACTION keys to Tariff and TariffSchedule. Removing
        // archives first removes the summaries, so the Site cascade cannot fail on
        // them whichever order its triggers fire in.
        await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[])', [deletedSiteIds]);
        await client.query('DELETE FROM "Site" WHERE id = ANY($1::text[])', [deletedSiteIds]);
        await transferTombstones(client, deletedSiteIds);
    }
}

export async function removeSignInIdentity(client: PoolClient, userId: string) {
    // Mirror accountForConfirmedEmail: a confirmed address takes precedence.
    // Tesla can claim an address only when there is no confirmed owner.
    await client.query(`
        DELETE FROM "EmailChallenge" c USING "User" u
        WHERE u.id = $1 AND c.purpose = 'sign_in' AND c.user_id IS NULL
          AND (
              (u.email_verified_at IS NOT NULL AND lower(c.email) = lower(u.email))
              OR ((u.email IS NULL OR u.email_verified_at IS NULL)
                  AND lower(c.email) = lower(u.tesla_email)
                  AND NOT EXISTS (
                      SELECT 1 FROM "User" owner
                      WHERE owner.email_verified_at IS NOT NULL AND lower(owner.email) = lower(c.email)
                  ))
          )
    `, [userId]);
    await client.query('DELETE FROM "User" WHERE id = $1', [userId]);
}
