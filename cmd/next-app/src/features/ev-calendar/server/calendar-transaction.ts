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
