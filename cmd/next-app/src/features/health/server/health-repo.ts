import { pool } from '@/lib/db';

export async function databaseTime() {
    const result = await pool.query('SELECT NOW() as time');
    return result.rows[0].time;
}

// Validate the same relations and archive column without scanning history on every uptime probe.
export async function checkStorage() {
    await pool.query('SELECT 1 FROM "Site" LIMIT 1');
    await pool.query('SELECT status FROM "EnergyDayArchive" LIMIT 1');
}

export async function storageCounts() {
    const sites = await pool.query('SELECT COUNT(*) FROM "Site"');
    const days = await pool.query(`SELECT COUNT(*) FROM "EnergyDayArchive" WHERE status IS DISTINCT FROM 'empty'`);
    return { sites: Number(sites.rows[0].count), energyDays: Number(days.rows[0].count) };
}
