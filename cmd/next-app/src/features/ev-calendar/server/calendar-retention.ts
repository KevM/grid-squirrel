import { pool } from '@/lib/db';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import { calendarCars } from '../domain/calendar-cars';
import { EvCalendarRepo } from './ev-calendar-repo';

// Independent of calendar sync, membership activity and provider availability.
export async function runCalendarRetention(db = pool, clock = () => Date.now()) {
    const deadline = clock() + 40_000;
    const now = new Date(clock());
    const repo = new EvCalendarRepo(db);
    const jobs = new SmartShiftJobsRepo(db);
    // Randomize the bounded batch so a failing home cannot block the queue.
    let failed = 0;
    const due = await db.query<{ site_id: string }>(
        `SELECT site_id FROM "SiteCalendarTripForecast"
         WHERE end_at <= $1 GROUP BY site_id HAVING max(prune_retry_at) IS NULL OR max(prune_retry_at) <= $1 ORDER BY random() LIMIT 50`, [now],
    ).catch(() => {
        failed++;
        return { rows: [] };
    });
    let deleted = 0;
    let checked = 0;
    for (const { site_id } of due.rows) {
        if (clock() >= deadline) break;
        checked++;
        try {
            deleted += await repo.pruneFinishedTrips(site_id, now, async client =>
                calendarCars(await jobs.list(site_id, client), 'updatedAt'));
        } catch {
            failed++;
            // An unavailable retry marker leaves this home due on the next pass.
            // Preserve the failure count and keep independent cleanup running.
            await db.query(`UPDATE "SiteCalendarTripForecast" SET prune_retry_at = $2::timestamptz + interval '15 minutes'
                WHERE site_id = $1 AND end_at <= $2`, [site_id, now]).catch(() => undefined);
        }
    }
    // These can outlive the last subscription. Neither requires an energy deduction.
    const [returns, legacy] = await Promise.allSettled([
        clearExpiredReturns(db, now),
        db.query(`DELETE FROM "SiteProcessedCalendarTrip" WHERE ctid IN
            (SELECT ctid FROM "SiteProcessedCalendarTrip" LIMIT 1000)`),
    ]);
    if (returns.status === 'rejected') failed++;
    if (legacy.status === 'rejected') failed++;
    return {
        checked, deleted, failed,
        clearedReturns: returns.status === 'fulfilled' ? returns.value.rowCount : 0,
        legacyRemoved: legacy.status === 'fulfilled' ? legacy.value.rowCount : 0,
    };
}

// A writer can commit a new return while the old deadline is due. Lock first,
// then read returns in a fresh statement snapshot. Busy cars remain due.
async function clearExpiredReturns(db: typeof pool, now: Date) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const due = await client.query(`SELECT id, site_id FROM "SiteLoadProfile"
            WHERE vehicle_unavailable_until <= $1 FOR UPDATE SKIP LOCKED`, [now]);
        // Pruning may hold the return while waiting for its car. Never wait back.
        // Include skipped expired rows in min() so their deadline stays due.
        await client.query(`DELETE FROM "SiteCalendarReturn" WHERE ctid IN (
            SELECT ctid FROM "SiteCalendarReturn" WHERE available_at <= $1 FOR UPDATE SKIP LOCKED
        )`, [now]);
        const result = await client.query(`UPDATE "SiteLoadProfile" p SET vehicle_unavailable_until = (
                SELECT min(available_at) FROM "SiteCalendarReturn" r
                WHERE r.site_id = p.site_id AND r.vehicle_job_id = p.id
            ) FROM jsonb_to_recordset($1::jsonb) AS due(site_id text, id text)
            WHERE p.site_id = due.site_id AND p.id = due.id`, [JSON.stringify(due.rows)]);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}
