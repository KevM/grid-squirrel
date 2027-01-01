import type { Pool, PoolClient } from 'pg';
import { mappedHomeGuard } from '@/lib/home-membership-access';

// Suspension keeps the feed and its normal expiry clock. Use the same membership
// test for fetching, the in-flight revision check, planning and completed drives.
export const activeFeeds = () => `SELECT feed.id FROM "SiteCalendarSubscription" feed
    JOIN "SiteMember" owner ON owner.site_id = feed.site_id AND owner.user_id = feed.created_by_user_id
    WHERE feed.site_id = $1 AND owner.access_suspended_at IS NULL ${mappedHomeGuard('owner')}`;

interface LockedFeed {
    id: string;
    created_at: Date;
}

// Replacement only owns active feeds. Edits and retention also need suspended
// feeds. Always acquire locks in id order, even across different scopes.
export async function withLockedCalendars<T>(
    db: Pool,
    siteId: string,
    scope: 'active' | 'all',
    work: (client: PoolClient, feeds: LockedFeed[], earliestCreated: Date | null) => Promise<{ value: T; rollback?: boolean }>,
): Promise<T> {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const filter = scope === 'active' ? `AND id IN (${activeFeeds()})` : '';
        const { rows } = await client.query<LockedFeed>(
            `SELECT id, created_at FROM "SiteCalendarSubscription"
             WHERE site_id = $1 ${filter} ORDER BY id FOR UPDATE`,
            [siteId],
        );
        const earliestCreated = rows.reduce<Date | null>(
            (min, row) => (!min || row.created_at < min ? row.created_at : min),
            null,
        );
        const result = await work(client, rows, earliestCreated);
        await client.query(result.rollback ? 'ROLLBACK' : 'COMMIT');
        return result.value;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Runs a change that affects the site's plan (an exclusion, ignored place, or calendar setting or
 * deletion) holding the site's calendar rows, so it serializes with `replaceSiteTripForecasts`.
 * It clears only the editor's validators, so the next sync re-reads their calendars
 * and re-chains the site instead of keeping trips routed around the old plan.
 */
export async function withSiteEditLock<T>(
    db: Pool,
    memberId: string | undefined,
    siteId: string,
    edit: (client: PoolClient, earliestCreated: Date | null) => Promise<T>,
): Promise<T> {
    return withLockedCalendars(db, siteId, 'all', async (client, _feeds, earliestCreated) => {
        const value = await edit(client, earliestCreated);
        await client.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL WHERE site_id = $1 AND created_by_user_id = $2', [siteId, memberId]);
        return { value };
    });
}
