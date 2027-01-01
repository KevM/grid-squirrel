import { expiredMembership } from './site-membership-expiry';
import { isDevDatabase } from './history-archive/bucket-guard';
import { pool } from './db';
import { withIoDeadline, checkIoDeadline, IoDeadlineError } from './io-deadline';
import { Importer } from './importer';
import { accountFingerprint, errorFields, logEvent } from './observability';
import { siteMembershipEnabled } from './site-membership-flag';
import { SiteMembershipService } from './site-membership-service';
import { createTeslaClientForUser } from './tesla-client-factory';
import { SiteRepo } from './site-repo';

const connectedAccount = `
    is_active = true
    AND NULLIF(refresh_token, '') IS NOT NULL
    AND auth_status IS DISTINCT FROM 'revoked'
    AND tesla_refresh_state IS DISTINCT FROM 'uncertain'
    AND tesla_refresh_state IS DISTINCT FROM 'reconnect_required'`;

// A Tesla product list covers the entire account. Any shared home makes it due
// every two hours. UTC windows prevent small cron delays from skipping a cycle.
const previewCutoff = `date_bin(
    CASE WHEN EXISTS (
        SELECT 1 FROM "SiteMember" mine
        JOIN "SiteMember" other ON other.site_id = mine.site_id AND other.user_id <> mine.user_id
        WHERE mine.user_id = u.id
    ) THEN interval '2 hours' ELSE interval '24 hours' END,
    now(), timestamptz '2000-01-01 00:00:00+00')`;

export async function reconcilePreviewSignIn(userId: string): Promise<void> {
    if (process.env.VERCEL_ENV !== 'preview' || !siteMembershipEnabled() || !await isDevDatabase(pool)) return;
    const { rows } = await pool.query(`SELECT id FROM "User" WHERE id = $1 AND ${connectedAccount}`, [userId]);
    if (rows.length) await checkMembership(userId, 3000);
}

async function checkMembership(userId: string, budgetMs?: number) {
    // Which step failed: the Tesla client, Tesla's product list, or the membership writes.
    let phase: 'client' | 'products' | 'sync' = 'client';
    try {
        // Bound Tesla I/O, never race the membership writes that enforce removals.
        const deadlineMs = budgetMs === undefined ? undefined : Date.now() + budgetMs;
        const withinBudget = async <T>(read: () => Promise<T>) => {
            if (deadlineMs === undefined) return read();
            const remaining = deadlineMs - Date.now();
            if (remaining <= 0) throw new IoDeadlineError();
            return withIoDeadline(remaining, read);
        };
        // Matching a Powerwall can require verifying other members and their replacement aliases.
        const clientForUser = (id: string) => withinBudget(() => deadlineMs === undefined
            ? createTeslaClientForUser(id)
            : createTeslaClientForUser(id, { rateLimit: 'surface', deadlineMs }));
        const client = await clientForUser(userId);
        if (!client) return 'skipped';
        checkIoDeadline();
        const fetchedAt = new Date();
        phase = 'products';
        const products = await withinBudget(() => client.getProducts());
        phase = 'sync';
        await new SiteMembershipService(client, new Importer(client), undefined, undefined, clientForUser)
            .syncLogin(userId, products, fetchedAt);
        return 'checked';
    } catch (error) {
        logEvent('warn', 'site.member.reconcile-failed', {
            accountId: accountFingerprint(userId), phase, ...errorFields(error),
        });
        return 'failed';
    }
}

/** Check each account's own Tesla list, independently of import's last_checked_at. */
export async function reconcileDueMemberships(deadlineMs: number, mode: 'daily' | 'preview' = 'daily'): Promise<{ checked: number; failed: number; deadRemoved: number; orphanedPurged: number }> {
    if (!siteMembershipEnabled()) return { checked: 0, failed: 0, deadRemoved: 0, orphanedPurged: 0 };
    const cutoff = mode === 'preview' ? previewCutoff : "now() - interval '24 hours'";
    const { rows } = await pool.query<{ id: string }>(`
        SELECT id FROM "User" u WHERE ${connectedAccount}
          AND (memberships_checked_at IS NULL OR memberships_checked_at < ${cutoff})
        ORDER BY memberships_attempted_at NULLS FIRST, memberships_checked_at NULLS FIRST, id LIMIT 50`);
    let checked = 0;
    let failed = 0;
    let deadRemoved = 0;
    let orphanedPurged = 0;
    for (const row of rows) {
        if (Date.now() >= deadlineMs - 5_000) break;
        // Stamp every attempt, so accounts that keep failing rotate behind the rest of the queue.
        await pool.query('UPDATE "User" SET memberships_attempted_at = now() WHERE id = $1', [row.id]);
        const result = await checkMembership(row.id);
        if (result === 'checked') checked++;
        if (result === 'failed') failed++;
    }
    // Dev must never run daily dead-account or orphan cleanup.
    if (mode === 'preview') return { checked, failed, deadRemoved, orphanedPurged };
    if (Date.now() < deadlineMs - 5_000) {
        const stale = await pool.query<{ site_id: string; user_id: string; tesla_energy_site_id: string }>(`
            SELECT m.site_id, m.user_id, m.tesla_energy_site_id
            FROM "SiteMember" m
            JOIN "Site" s ON s.id = m.site_id
            JOIN "User" u ON u.id = m.user_id
            WHERE ${expiredMembership}
            ORDER BY m.last_seen_in_tesla_at LIMIT 50`);
        const sites = new SiteRepo();
        for (const member of stale.rows) {
            if (Date.now() >= deadlineMs - 5_000) break;
            try {
                if (await sites.removeDeadMember(member.site_id, member.user_id, member.tesla_energy_site_id)) deadRemoved++;
            } catch (error) {
                failed++;
                logEvent('warn', 'site.member.dead-cleanup-failed', {
                    siteId: member.site_id,
                    accountId: accountFingerprint(member.user_id), error,
                });
            }
        }
        if (Date.now() < deadlineMs - 5_000) {
            try {
                orphanedPurged = (await sites.purgeOrphanedSites()).length;
            } catch (error) {
                failed++;
                logEvent('warn', 'site.orphaned.purge-failed', { error });
            }
        }
    }
    return { checked, failed, deadRemoved, orphanedPurged };
}
