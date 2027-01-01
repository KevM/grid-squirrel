import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import { STARTER_LOAD_PROFILES } from '@/features/load-planning/domain/job-catalog';
import type { CreateJobInput, SiteLoadProfile, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { tryRollback } from '@/lib/pg-transaction';
import { prepareNewJob, prepareJobUpdate, SmartShiftJobsValidationError } from './job-input';
import {
    type RawSiteLoadProfileRow,
    SELECT_COLUMNS,
    mapRow,
    insertJob,
    readOrdered,
    clearOtherCalendarDefaults,
    preserveCalendarDefault,
} from './job-storage';

export { SmartShiftJobsValidationError };

export class SmartShiftJobsNotFoundError extends Error {
    constructor(message = 'Job not found.') {
        super(message);
        this.name = 'SmartShiftJobsNotFoundError';
    }
}

export class SmartShiftJobsRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.db.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            discard = !await tryRollback(client);
            throw error;
        } finally {
            client.release(discard);
        }
    }

    /** Saved jobs in display order, without seeding (for background readers such as calendar sync). */
    async list(siteId: string, client: PoolClient | Pool = this.db): Promise<SiteLoadProfile[]> {
        return readOrdered(client, siteId);
    }

    /**
     * Returns all saved jobs for `siteId`. Seeds the starter jobs once when
     * `Site.load_profiles_seeded_at IS NULL`, then stamps `load_profiles_seeded_at`.
     * Deleting all jobs later returns `[]` without re-seeding.
     */
    async listOrSeed(siteId: string): Promise<SiteLoadProfile[]> {
        // Fast read path: avoid checking out a dedicated client and taking a Site FOR UPDATE
        // write lock on the common case where starter jobs were already seeded.
        const fastRes = await this.db.query<
            { load_profiles_seeded_at: Date | string | null } & Partial<RawSiteLoadProfileRow>
        >(
            `SELECT s.load_profiles_seeded_at,
                    p.id, p.site_id, p.name, p.kind, p.energy_kwh, p.duration_hours,
                    p.car_settings, p.size, p.action_verb, p.symbol, p.sort_order,
                    p.is_selected, p.is_last_ev, p.created_at, p.updated_at
             FROM "Site" s
             LEFT JOIN "SiteLoadProfile" p ON p.site_id = s.id
             WHERE s.id = $1
             ORDER BY p.sort_order ASC, p.created_at ASC`,
            [siteId],
        );
        if (fastRes.rows.length === 0) {
            return [];
        }
        if (fastRes.rows[0].load_profiles_seeded_at !== null) {
            return fastRes.rows
                .filter((row): row is RawSiteLoadProfileRow & { load_profiles_seeded_at: Date | string } => row.id != null)
                .map(mapRow);
        }

        return this.transaction(async client => {
            const siteRes = await client.query<{ load_profiles_seeded_at: Date | string | null }>(
                `SELECT load_profiles_seeded_at
                 FROM "Site"
                 WHERE id = $1
                 FOR UPDATE`,
                [siteId],
            );
            if (siteRes.rows.length === 0) {
                return [];
            }

            const alreadySeeded = siteRes.rows[0].load_profiles_seeded_at !== null;
            if (!alreadySeeded) {
                for (const seed of STARTER_LOAD_PROFILES) {
                    await insertJob(client, siteId, seed, true);
                }
                await client.query(
                    `UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = $1`,
                    [siteId],
                );
            }

            return readOrdered(client, siteId);
        });
    }

    async create(siteId: string, input: CreateJobInput): Promise<SiteLoadProfile> {
        const job = await prepareNewJob(input);
        return this.transaction(async client => {
            // Creating the first job explicitly opts out of starter jobs.
            const siteRes = await client.query<{ load_profiles_seeded_at: Date | string | null }>(
                `SELECT load_profiles_seeded_at FROM "Site" WHERE id = $1 FOR UPDATE`,
                [siteId],
            );
            if (siteRes.rows.length === 0) {
                throw new SmartShiftJobsNotFoundError('Site not found.');
            }
            if (siteRes.rows[0].load_profiles_seeded_at === null) {
                await client.query(`UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = $1`, [siteId]);
            }

            const existing = await readOrdered(client, siteId);
            const nextOrder = existing.length > 0 ? Math.max(...existing.map(r => r.sortOrder)) + 1 : 0;
            const isSelected = existing.length === 0;
            const isLastEv = job.kind === 'car' && !existing.some(r => r.isLastEv);
            const id = randomUUID();

            const settings = job.carSettings;
            if (settings) {
                const cars = existing.filter(job => job.kind === 'car' && job.carSettings);
                if (!cars.length) settings.isDefaultCalendarCar ??= true;
                else if (!settings.isDefaultCalendarCar) await preserveCalendarDefault(client, siteId, cars);
            }
            if (job.kind === 'car' && settings?.isDefaultCalendarCar) {
                await clearOtherCalendarDefaults(client, siteId, id);
            }
            const row = await insertJob(client, siteId, { ...job, id, sortOrder: nextOrder, isSelected, isLastEv });
            return mapRow(row);
        });
    }

    async update(siteId: string, jobId: string, patch: UpdateJobInput): Promise<SiteLoadProfile> {
        return this.transaction(async client => {
            const existingRes = await client.query<RawSiteLoadProfileRow>(
                `SELECT ${SELECT_COLUMNS}
                 FROM "SiteLoadProfile"
                 WHERE site_id = $1 AND id = $2
                 FOR UPDATE`,
                [siteId, jobId],
            );
            if (existingRes.rows.length === 0) {
                throw new SmartShiftJobsNotFoundError();
            }
            const current = mapRow(existingRes.rows[0]);

            const job = await prepareJobUpdate(current, patch);
            if (job.kind === 'car' && job.carSettings?.isDefaultCalendarCar) {
                await clearOtherCalendarDefaults(client, siteId, jobId);
            }
            const updatedRes = await client.query<RawSiteLoadProfileRow>(
                `UPDATE "SiteLoadProfile"
                 SET name = $3,
                     energy_kwh = $4,
                     duration_hours = $5,
                     car_settings = $6::jsonb,
                     size = $7,
                     action_verb = $8,
                     symbol = $9,
                     updated_at = now()
                 WHERE site_id = $1 AND id = $2
                 RETURNING ${SELECT_COLUMNS}`,
                [
                    siteId,
                    jobId,
                    job.name,
                    job.energyKwh,
                    job.durationHours,
                    job.carSettings ? JSON.stringify(job.carSettings) : null,
                    job.size,
                    job.actionVerb,
                    job.symbol,
                ],
            );
            return mapRow(updatedRes.rows[0]);
        });
    }

    async delete(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        return this.transaction(async client => {
            const rows = await readOrdered(client, siteId);
            const target = rows.find(r => r.id === jobId);
            if (!target) {
                throw new SmartShiftJobsNotFoundError();
            }

            await client.query(`DELETE FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2`, [siteId, jobId]);

            const remaining = rows.filter(r => r.id !== jobId);
            for (let i = 0; i < remaining.length; i += 1) {
                if (remaining[i].sortOrder !== i) {
                    await client.query(
                        `UPDATE "SiteLoadProfile" SET sort_order = $3 WHERE site_id = $1 AND id = $2`,
                        [siteId, remaining[i].id, i],
                    );
                }
            }

            let nextSelectedId = remaining.find(r => r.isSelected)?.id ?? null;
            if (target.isSelected && remaining.length > 0) {
                nextSelectedId = remaining[0].id;
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_selected = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, nextSelectedId],
                );
            }

            if (target.isLastEv) {
                const cars = remaining.filter(r => r.kind === 'car');
                const nextEv =
                    (nextSelectedId ? cars.find(c => c.id === nextSelectedId) : undefined) ?? cars[0] ?? null;
                if (nextEv) {
                    await client.query(
                        `UPDATE "SiteLoadProfile" SET is_last_ev = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                        [siteId, nextEv.id],
                    );
                }
            }

            return readOrdered(client, siteId);
        });
    }

    async duplicate(siteId: string, sourceJobId: string): Promise<SiteLoadProfile[]> {
        return this.transaction(async client => {
            const rows = await readOrdered(client, siteId);
            const sourceIndex = rows.findIndex(r => r.id === sourceJobId);
            if (sourceIndex === -1) {
                throw new SmartShiftJobsNotFoundError();
            }
            const source = rows[sourceIndex];
            if (source.carSettings) {
                await preserveCalendarDefault(client, siteId, rows.filter(job => job.kind === 'car' && job.carSettings));
            }
            const copyName = `${source.name} copy`.slice(0, 120);
            const copyId = randomUUID();

            // Shift subsequent items down by 1 so copy lands right after source.
            for (let i = rows.length - 1; i > sourceIndex; i -= 1) {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET sort_order = $3 WHERE site_id = $1 AND id = $2`,
                    [siteId, rows[i].id, i + 1],
                );
            }

            const carSettings = source.carSettings ? { ...source.carSettings } : null;
            if (carSettings) delete carSettings.isDefaultCalendarCar;
            await insertJob(client, siteId, {
                ...source, id: copyId, name: copyName, carSettings,
                sortOrder: sourceIndex + 1, isSelected: false, isLastEv: false,
            });

            return readOrdered(client, siteId);
        });
    }

    async reorder(siteId: string, orderedIds: string[]): Promise<SiteLoadProfile[]> {
        return this.transaction(async client => {
            const rows = await readOrdered(client, siteId);
            const existingIds = new Set(rows.map(r => r.id));
            if (
                orderedIds.length !== rows.length ||
                new Set(orderedIds).size !== orderedIds.length ||
                orderedIds.some(id => !existingIds.has(id))
            ) {
                throw new SmartShiftJobsValidationError('Ordered job ids must match existing jobs.');
            }

            for (let i = 0; i < orderedIds.length; i += 1) {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET sort_order = $3, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, orderedIds[i], i],
                );
            }

            return readOrdered(client, siteId);
        });
    }

    async select(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        return this.transaction(async client => {
            const rows = await readOrdered(client, siteId);
            const target = rows.find(r => r.id === jobId);
            if (!target) {
                throw new SmartShiftJobsNotFoundError();
            }

            await client.query(
                `UPDATE "SiteLoadProfile" SET is_selected = false WHERE site_id = $1 AND is_selected = true`,
                [siteId],
            );
            await client.query(
                `UPDATE "SiteLoadProfile" SET is_selected = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                [siteId, jobId],
            );

            if (target.kind === 'car') {
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_last_ev = false WHERE site_id = $1 AND is_last_ev = true`,
                    [siteId],
                );
                await client.query(
                    `UPDATE "SiteLoadProfile" SET is_last_ev = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
                    [siteId, jobId],
                );
            }

            return readOrdered(client, siteId);
        });
    }
}
