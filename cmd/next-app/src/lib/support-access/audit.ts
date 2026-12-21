import { PAUSED_SITE_IDS } from '../history-archive/paused-alias';
import { SUPPORT_EMAIL } from '@/lib/brand';
import { pool } from '@/lib/db';
import { sendEmail } from '@/lib/email/send-email';
import { logEvent } from '@/lib/observability';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';

export interface SupportAccessEvent {
    grantId: string;
    siteId: string;
    adminId: string;
    customerId: string;
    reason: string;
    action: 'started' | 'viewed' | 'ended';
    categories: string[];
    occurredAt: Date;
}

function memberSql() {
    const member = siteMembershipEnabled()
        ? 'EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = $1)'
        : 's.user_id = $1';
    return `${member} AND s.id NOT IN (${PAUSED_SITE_IDS})
        AND NOT EXISTS (SELECT 1 FROM "SiteMember" denied WHERE denied.site_id = s.id
            AND denied.user_id = $1 AND denied.access_suspended_at IS NOT NULL)`;
}

const scope = 'customer_id = $1 AND site_id = $2 AND grant_id = $3 AND admin_id = $4 AND reason = $5';

async function persist(event: SupportAccessEvent) {
    const { customerId, siteId, grantId, adminId, reason, occurredAt, action } = event;
    const values = [customerId, siteId, grantId, adminId, reason, occurredAt];
    if (![customerId, siteId, grantId, adminId, reason].every(value => value.trim())) throw new Error();

    if (action === 'started') {
        // Persist before sending. Retrying the same start can finish an interrupted send.
        const result = await pool.query<{ email: string }>(`
            WITH recipient AS (
                SELECT u.email FROM "User" u JOIN "Site" s ON s.id = $2
                JOIN "SupportAccessGrant" g ON g.id::text = $3 AND g.site_id = s.id
                    AND g.customer_id = u.id AND g.admin_id = $4
                    AND g.revoked_at IS NULL AND NOT g.started AND g.expires_at > clock_timestamp()
                WHERE u.id = $1 AND u.email_verified_at IS NOT NULL AND u.email IS NOT NULL AND ${memberSql()}
            ), attempt AS (
                INSERT INTO "SupportAccessAudit" AS a
                    (customer_id, site_id, grant_id, admin_id, reason, started_at)
                SELECT $1, $2, $3, $4, $5, $6 FROM recipient
                ON CONFLICT (grant_id) DO UPDATE SET started_at = a.started_at
                WHERE a.customer_id = $1 AND a.site_id = $2 AND a.admin_id = $4 AND a.reason = $5
                    AND a.started_at = $6 AND a.ended_at IS NULL AND NOT a.notified
                RETURNING grant_id
            )
            SELECT email FROM recipient CROSS JOIN attempt`, values);
        const to = result.rows[0]?.email;
        if (!to) throw new Error();
        const text = `Grid Squirrel support began read-only access to your home at ${occurredAt.toUTCString()}. Access lasts up to 24 hours. You can review support access history in Account. If you didn’t approve this, contact ${SUPPORT_EMAIL} right away.`;
        const delivery = await sendEmail({
            to, category: 'support_access', subject: 'Grid Squirrel support access started',
            text, html: `<p>${text}</p>`, idempotencyKey: `support-start/${grantId}`,
        });
        if (delivery.status !== 'sent') throw new Error();
        const confirmed = await pool.query(`
            UPDATE "SupportAccessAudit" SET notified = true
            WHERE ${scope} AND started_at = $6 AND ended_at IS NULL`, values);
        if (confirmed.rowCount !== 1) throw new Error();
        return;
    }

    if (action === 'ended') {
        // Revocation can follow membership removal or an interrupted start.
        const ended = await pool.query(`
            UPDATE "SupportAccessAudit" SET ended_at = COALESCE(ended_at, LEAST($6, started_at + interval '24 hours'))
            WHERE ${scope} AND started_at <= $6`, values);
        if (ended.rowCount !== 1) throw new Error();
        return;
    }

    const categories = [...new Set(event.categories.map(category => category.trim()))];
    if (action !== 'viewed' || !categories.length || categories.includes('')) throw new Error();
    // Lock the session through insertion so an end cannot race past this check.
    const viewed = await pool.query(`
        INSERT INTO "SupportAccessView" (grant_id, viewed_at, categories)
        SELECT grant_id, stamp.at, $6 FROM "SupportAccessAudit"
        CROSS JOIN (SELECT clock_timestamp() AS at) stamp
        WHERE ${scope} AND notified AND ended_at IS NULL
            AND started_at <= stamp.at AND stamp.at < started_at + interval '24 hours'
        FOR UPDATE OF "SupportAccessAudit"`, [...values.slice(0, 5), categories]);
    if (viewed.rowCount !== 1) throw new Error();
}

export async function recordSupportAccess(event: SupportAccessEvent): Promise<void> {
    try {
        await persist(event);
    } catch {
        logEvent('error', 'support.audit.failed', { action: event.action });
        throw new Error('Could not record support access');
    }
}

export interface SupportHistoryEntry {
    home: string;
    reason: string;
    started: Date;
    ended: Date | null;
    categories: string[];
}

export async function supportHistory(customerId: string): Promise<SupportHistoryEntry[]> {
    const result = await pool.query<SupportHistoryEntry>(`
        SELECT s.name AS home, a.reason, a.started_at AS started,
            COALESCE(a.ended_at, g.revoked_at, CASE WHEN now() >= a.started_at + interval '24 hours'
                THEN a.started_at + interval '24 hours' END) AS ended,
            ARRAY(SELECT DISTINCT category FROM "SupportAccessView" v,
                unnest(v.categories) AS category WHERE v.grant_id = a.grant_id ORDER BY category) AS categories
        FROM "SupportAccessAudit" a JOIN "Site" s ON s.id = a.site_id
        LEFT JOIN "SupportAccessGrant" g ON g.id::text = a.grant_id
        WHERE a.customer_id = $1 AND a.notified AND g.started IS DISTINCT FROM false AND ${memberSql()}
        ORDER BY a.started_at DESC`, [customerId]);
    return result.rows;
}
