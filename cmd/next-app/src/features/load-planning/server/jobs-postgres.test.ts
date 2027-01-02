import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { SmartShiftJobsRepo } from './jobs-repo';

describe.skipIf(!safeSocket)('SiteLoadProfile (isolated PostgreSQL)', () => {
    let pool: Pool;
    let repo: SmartShiftJobsRepo;

    beforeAll(async () => {
        pool = await createActivityTestDatabase('smart_shift_jobs');
        await pool.query(`
            INSERT INTO "User" (id) VALUES ('u1') ON CONFLICT (id) DO NOTHING;
            INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1') ON CONFLICT (id) DO NOTHING;
        `);

        const migration = (await readdir('db-migrations')).find(file =>
            file.endsWith('_add_site_load_profile.sql'),
        );
        if (!migration) throw new Error('add_site_load_profile migration missing');
        const sql = await readFile(`db-migrations/${migration}`, 'utf8');
        await pool.query(sql);
        await pool.query(sql); // idempotent

        repo = new SmartShiftJobsRepo(pool);
    });

    afterAll(async () => {
        await pool?.end();
    });

    beforeEach(async () => {
        await pool.query('TRUNCATE "SiteLoadProfile"');
        await pool.query(`
            INSERT INTO "Site" (id, user_id, load_profiles_seeded_at)
            VALUES ('s1', 'u1', NULL)
            ON CONFLICT (id) DO UPDATE SET load_profiles_seeded_at = NULL
        `);
    });

    it('enforces RLS and role privileges on SiteLoadProfile', async () => {
        const rlsRes = await pool.query<{ rowsecurity: boolean }>(
            `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'SiteLoadProfile'`,
        );
        expect(rlsRes.rows[0]?.rowsecurity).toBe(true);

        const privRes = await pool.query<{ grantee: string; privilege_type: string }>(
            `SELECT grantee, privilege_type
             FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'SiteLoadProfile'`,
        );
        const grantees = new Set(privRes.rows.map(r => r.grantee));
        expect(grantees.has('service_role')).toBe(true);
        expect(grantees.has('anon')).toBe(false);
        expect(grantees.has('authenticated')).toBe(false);
    });

    it('seeds three starter jobs once and never re-seeds after deleting all jobs', async () => {
        const first = await repo.listOrSeed('s1');
        expect(first).toHaveLength(3);
        expect(first.map(j => j.id)).toEqual([
            'car',
            'washer-dryer-combo',
            'dishwasher',
        ]);
        expect(first[0].carSettings?.isDefaultCalendarCar).toBe(true);
        expect(first[0].isSelected).toBe(true);
        expect(first[0].isLastEv).toBe(true);

        for (const job of first) {
            await repo.delete('s1', job.id);
        }

        const afterDelete = await repo.listOrSeed('s1');
        expect(afterDelete).toEqual([]);
    });

    it('serializes first reads and concurrent copies without losing list positions', async () => {
        const [first, second] = await Promise.all([repo.listOrSeed('s1'), repo.listOrSeed('s1')]);
        expect(first).toHaveLength(3);
        expect(second).toEqual(first);
        await Promise.all([repo.duplicate('s1', 'car'), repo.duplicate('s1', 'car')]);
        const jobs = await repo.list('s1');
        expect(jobs.map(job => job.sortOrder)).toEqual([0, 1, 2, 3, 4]);
        expect(jobs.filter(job => job.isSelected).map(job => job.id)).toEqual(['car']);
        expect(jobs.filter(job => job.carSettings?.isDefaultCalendarCar)).toHaveLength(1);
    });

    it('preserves an edited former starter job without adding new defaults', async () => {
        await pool.query(`
            UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = 's1';
            INSERT INTO "SiteLoadProfile" (site_id, id, name, kind, energy_kwh, duration_hours, is_selected)
            VALUES ('s1', 'dryer', 'Dry towels', 'appliance', 4, 1, true)
        `);

        expect(await repo.listOrSeed('s1')).toMatchObject([
            { id: 'dryer', name: 'Dry towels', energyKwh: 4, isSelected: true },
        ]);
    });

    it('reads already-seeded jobs without waiting on a Site row lock', async () => {
        const seeded = await repo.listOrSeed('s1');
        const locker = await pool.connect();
        try {
            await locker.query('BEGIN');
            await locker.query(`SELECT 1 FROM "Site" WHERE id = 's1' FOR UPDATE`);
            const read = await Promise.race([
                repo.listOrSeed('s1'),
                new Promise<'blocked'>(resolve => setTimeout(() => resolve('blocked'), 2_000)),
            ]);
            expect(read).toEqual(seeded);
        } finally {
            await locker.query('ROLLBACK');
            locker.release();
        }
    });

    it('enforces unique partial indexes and CHECK constraints', async () => {
        await repo.listOrSeed('s1');

        // Duplicate is_selected fails unique partial index
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, is_selected)
                 VALUES ('extra', 's1', 'Extra', 'custom', 2, 1, true)`,
            ),
        ).rejects.toThrow();

        // Duplicate is_last_ev fails unique partial index
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings, is_last_ev)
                 VALUES ('extra-car', 's1', 'Extra EV', 'car', 10, 2, '{"capacityKwh":60,"initialStateOfCharge":20,"targetStateOfCharge":80,"chargingLevel":"level2"}'::jsonb, true)`,
            ),
        ).rejects.toThrow();

        // car without car_settings fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings)
                 VALUES ('bad-car', 's1', 'Bad EV', 'car', 10, 2, NULL)`,
            ),
        ).rejects.toThrow();

        // size on non-custom fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, size)
                 VALUES ('bad-size', 's1', 'Bad Size', 'appliance', 5, 2, 'small')`,
            ),
        ).rejects.toThrow();

        // non-positive energy_kwh fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours)
                 VALUES ('bad-kwh', 's1', 'Bad kWh', 'custom', 0, 2)`,
            ),
        ).rejects.toThrow();
    });

    it('keeps only the original car as default on duplicate and leaves the copy unset if it becomes the sole car', async () => {
        await repo.listOrSeed('s1');
        const jobs = await repo.duplicate('s1', 'car');
        expect(jobs.filter(job => job.carSettings?.isDefaultCalendarCar).map(job => job.id)).toEqual(['car']);
        const copy = jobs.find(job => job.kind === 'car' && job.id !== 'car');
        expect(copy?.carSettings?.isDefaultCalendarCar).toBeUndefined();

        const remaining = await repo.delete('s1', 'car');
        const loneCar = remaining.find(job => job.kind === 'car');
        expect(loneCar?.id).toBe(copy?.id);
        expect(loneCar?.carSettings?.isDefaultCalendarCar).toBeUndefined();
    });

    it('preserves a legacy single car when adding a second and honors a new default', async () => {
        const [first] = await repo.listOrSeed('s1');
        const settings = { ...first.carSettings!, isDefaultCalendarCar: false };
        await pool.query(`UPDATE "SiteLoadProfile" SET car_settings = car_settings - 'isDefaultCalendarCar'
            WHERE site_id = 's1' AND id = 'car'`);
        const input = { name: 'Second', kind: 'car' as const, carSettings: settings, energyKwh: 10, durationHours: 2 };
        await repo.create('s1', input);
        const defaults = async () => (await repo.list('s1')).filter(job => job.carSettings?.isDefaultCalendarCar);
        expect((await defaults()).map(job => job.id)).toEqual(['car']);
        const chosen = await repo.create('s1', {
            ...input, name: 'Third', carSettings: { ...settings, isDefaultCalendarCar: true },
        });
        expect((await defaults()).map(job => job.id)).toEqual([chosen.id]);
    });

    it('keeps job order, selected appliance and last car independent across list edits', async () => {
        const seeded = await repo.listOrSeed('s1');
        const jobs = await repo.duplicate('s1', 'car');
        const copy = jobs.find(job => !seeded.some(original => original.id === job.id))!;
        expect(jobs.map(job => job.sortOrder)).toEqual([0, 1, 2, 3]);
        expect(jobs[1].id).toBe(copy.id);
        const ids = jobs.map(job => job.id).reverse();
        const reordered = await repo.reorder('s1', ids);
        expect(reordered.map(job => job.id)).toEqual(ids);
        await repo.select('s1', copy.id);
        const appliance = await repo.select('s1', ids[0]);
        expect(appliance.find(job => job.isLastEv)?.id).toBe(copy.id);
        const remaining = await repo.delete('s1', copy.id);
        expect(remaining.map(job => job.sortOrder)).toEqual([0, 1, 2]);
        expect(remaining.find(job => job.isSelected)?.id).toBe(ids[0]);
        expect(remaining.find(job => job.isLastEv)?.id).toBe('car');
    });

    it('cascades deletes when Site is deleted and updates selected/lastEv on delete', async () => {
        await repo.listOrSeed('s1');
        const remaining = await repo.delete('s1', 'car');
        expect(remaining).toHaveLength(2);
        expect(remaining[0].id).toBe('washer-dryer-combo');
        expect(remaining[0].isSelected).toBe(true);

        await pool.query(`DELETE FROM "Site" WHERE id = 's1'`);
        const countRes = await pool.query<{ count: string }>(
            `SELECT COUNT(*)::text AS count FROM "SiteLoadProfile" WHERE site_id = 's1'`,
        );
        expect(countRes.rows[0].count).toBe('0');
    });
});
