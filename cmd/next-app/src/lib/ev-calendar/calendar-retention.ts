import { pool } from '../db';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import { calendarCars } from './calendar-sync-service';
import { EvCalendarRepo } from './ev-calendar-repo';

// Independent of calendar sync, membership activity and provider availability.
export async function runCalendarRetention(db = pool, clock = () => Date.now()) {
    const deadline = clock() + 40_000;
    const now = new Date(clock());
    const repo = new EvCalendarRepo(db);
    const jobs = new SmartShiftJobsRepo(db);
    // Randomize the bounded batch so a failing home cannot block the queue.
    const due = await db.query<{ site_id: string }>(
        `SELECT site_id FROM "SiteCalendarTripForecast"
         WHERE end_at <= $1 GROUP BY site_id ORDER BY random() LIMIT 50`, [now],
    );
    let deleted = 0;
    let failed = 0;
    let checked = 0;
    for (const { site_id } of due.rows) {
        if (clock() >= deadline) break;
        checked++;
        try {
            deleted += await repo.pruneFinishedTrips(site_id, now, async client =>
                calendarCars(await jobs.list(site_id, client)).pruneCars);
        } catch {
            // Rollback leaves this site's work due for the next tick.
            failed++;
        }
    }
    // These can outlive the last subscription. Neither requires an energy deduction.
    const returns = await db.query(
        'UPDATE "SiteLoadProfile" SET vehicle_unavailable_until = NULL WHERE vehicle_unavailable_until <= $1',
        [now],
    );
    const legacy = await db.query(
        `DELETE FROM "SiteProcessedCalendarTrip" WHERE ctid IN
         (SELECT ctid FROM "SiteProcessedCalendarTrip" LIMIT 1000)`,
    );
    return { checked, deleted, failed, clearedReturns: returns.rowCount, legacyRemoved: legacy.rowCount };
}
