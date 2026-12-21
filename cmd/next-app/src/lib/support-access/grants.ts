import { memberSql } from './membership';
import { logEvent } from '../observability';
import { pool } from '../db';
import { recordSupportAccess } from './audit';

interface Grant {
    grantId: string;
    siteId: string;
    adminId: string;
    customerId: string;
    reason: string;
    createdAt: Date;
    expiresAt: Date;
    endedAt: Date;
}

const columns = `g.id AS "grantId", g.site_id AS "siteId", g.admin_id AS "adminId",
    g.customer_id AS "customerId", g.reason, g.created_at AS "createdAt",
    g.expires_at AS "expiresAt", least(g.revoked_at, g.expires_at) AS "endedAt"`;

const active = `g.started AND g.revoked_at IS NULL AND g.expires_at > clock_timestamp()`;
const eligible = `EXISTS (SELECT 1 FROM "User" a WHERE a.id = g.admin_id AND a.is_active AND 'admin' = ANY(a.roles))
    AND EXISTS (SELECT 1 FROM "User" c WHERE c.id = g.customer_id AND c.is_active)`;

function currentMember(actor: '$2' | '$3' | 'g.customer_id') {
    return `EXISTS (SELECT 1 FROM "Site" s JOIN "User" actor ON actor.id = ${actor} AND actor.is_active
        WHERE s.id = g.site_id AND ${memberSql(actor)})`;
}

function audit({ grantId, siteId, adminId, customerId, reason }: Grant,
    action: 'started' | 'viewed' | 'ended', occurredAt: Date) {
    return recordSupportAccess({ grantId, siteId, adminId, customerId, reason, action,
        occurredAt, categories: action === 'viewed' ? ['history_status'] : [] });
}

export async function startGrant(siteId: string, customerId: string, adminId: string, reason: string) {
    const { rows: [grant] } = await pool.query<Grant>(`
        INSERT INTO "SupportAccessGrant" AS g (site_id, customer_id, admin_id, reason)
        SELECT m.site_id, m.user_id, a.id, $4 FROM "SiteMember" m
        JOIN "Site" s ON s.id = m.site_id
        JOIN "User" c ON c.id = m.user_id AND c.is_active
        JOIN "User" a ON a.id = $3 AND a.is_active AND 'admin' = ANY(a.roles)
        WHERE m.site_id = $1 AND m.user_id = $2 AND m.user_id <> a.id
          AND ${memberSql('$2')}
        RETURNING ${columns}`, [siteId, customerId, adminId, reason]);
    if (!grant) return null;
    const discardPending = () => pool.query('DELETE FROM "SupportAccessGrant" WHERE id = $1 AND NOT started', [grant.grantId]);
    try {
        await audit(grant, 'started', grant.createdAt);
        const result = await pool.query(`UPDATE "SupportAccessGrant" g SET started = true
            WHERE g.id = $1 AND g.revoked_at IS NULL AND g.expires_at > clock_timestamp() AND ${eligible}
              AND ${currentMember('g.customer_id')}`, [grant.grantId]);
        if (result.rowCount) return { grantId: grant.grantId, expiresAt: grant.expiresAt };
    } catch (error) {
        // A lost response may hide a committed activation. Never delete a started grant.
        await discardPending().catch(() => undefined);
        throw error;
    }
    await discardPending();
    return null;
}

export async function listGrants(siteId: string, actorId: string) {
    const result = await pool.query(`SELECT g.id AS "grantId",
        g.expires_at AS "expiresAt" FROM "SupportAccessGrant" g WHERE g.site_id = $1 AND ${active} AND ${eligible}
        AND ${currentMember('$2')}`, [siteId, actorId]);
    return result.rows;
}

async function recordEnd(grant: Grant) {
    await audit(grant, 'ended', grant.endedAt);
    await pool.query('UPDATE "SupportAccessGrant" SET end_recorded = true WHERE id = $1', [grant.grantId]);
}

// Any current member may stop access. Never roll back revocation on audit failure.
export async function revokeGrant(siteId: string, grantId: string, actorId: string) {
    const { rows: [grant] } = await pool.query<Grant>(`
        UPDATE "SupportAccessGrant" g SET revoked_at = clock_timestamp()
        WHERE g.site_id = $1 AND g.id = $2 AND ${active}
          AND ${currentMember('$3')} RETURNING ${columns}`, [siteId, grantId, actorId]);
    if (!grant) return false;
    try {
        await recordEnd(grant);
    } catch {
        // The grant is already closed. Reconciliation retries the original end time.
        logEvent('warn', 'support.end_audit.pending', {});
    }
    return true;
}

// The audit sink must deduplicate ended events by grant ID across retries.
export async function reconcileGrantEnds() {
    const { rows } = await pool.query<Grant>(`SELECT ${columns} FROM "SupportAccessGrant" g
        WHERE g.started AND NOT g.end_recorded AND (g.revoked_at IS NOT NULL OR g.expires_at <= now())
        ORDER BY g.end_attempted_at NULLS FIRST, g.expires_at LIMIT 50`);
    let failed = false;
    for (const grant of rows) {
        try {
            await pool.query('UPDATE "SupportAccessGrant" SET end_attempted_at = clock_timestamp() WHERE id = $1', [grant.grantId]);
            await recordEnd(grant);
        } catch {
            // Leave this grant retryable and let the cron report a partial failure.
            failed = true;
        }
    }
    if (failed) throw new Error('Some support end audits failed');
}

export async function readHistoryStatus(grantId: string, adminId: string) {
    const predicate = `g.id = $1 AND g.admin_id = $2 AND ${active} AND ${eligible}
        AND ${currentMember('g.customer_id')}`;
    const { rows: [grant] } = await pool.query<Grant>(`
        SELECT ${columns} FROM "SupportAccessGrant" g WHERE ${predicate}`, [grantId, adminId]);
    if (!grant) return null;
    await audit(grant, 'viewed', new Date());
    // Reauthorize after the asynchronous audit, in the statement that reads the data.
    const { rows: [status] } = await pool.query(`
        SELECT (SELECT a.status FROM "EnergyDayArchive" a WHERE a.site_id = g.site_id
            ORDER BY a.day_start DESC LIMIT 1) AS "latestDayStatus"
        FROM "SupportAccessGrant" g WHERE ${predicate}`, [grantId, adminId]);
    return status ?? null;
}
