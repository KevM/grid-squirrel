import type { Pool, PoolClient } from 'pg';
import type { SmartShiftCarSettingsDTO } from '@/features/load-planning/contracts';
import { type JobKind, type JobSize, type SiteLoadProfile } from '@/features/load-planning/domain/jobs';

export interface RawSiteLoadProfileRow {
    id: string;
    site_id: string;
    name: string;
    kind: JobKind;
    energy_kwh: number | string;
    duration_hours: number | string;
    car_settings: SmartShiftCarSettingsDTO | string | null;
    size: JobSize | null;
    action_verb: string | null;
    symbol: string | null;
    sort_order: number | string;
    is_selected: boolean | number;
    is_last_ev: boolean | number;
    created_at: Date | string;
    updated_at: Date | string;
}

function parseCarSettings(raw: SmartShiftCarSettingsDTO | string | null): SmartShiftCarSettingsDTO | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'string') {
        try {
            return JSON.parse(raw) as SmartShiftCarSettingsDTO;
        } catch {
            return null;
        }
    }
    return raw;
}

function toIsoString(value: Date | string): string {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function mapRow(row: RawSiteLoadProfileRow): SiteLoadProfile {
    return {
        id: row.id,
        name: row.name,
        kind: row.kind,
        energyKwh: Number(row.energy_kwh),
        durationHours: Number(row.duration_hours),
        carSettings: parseCarSettings(row.car_settings),
        size: row.size ?? null,
        actionVerb: row.action_verb ?? null,
        symbol: row.symbol ?? null,
        sortOrder: Number(row.sort_order),
        isSelected: Boolean(row.is_selected),
        isLastEv: Boolean(row.is_last_ev),
        createdAt: toIsoString(row.created_at),
        updatedAt: toIsoString(row.updated_at),
    };
}

const insertColumns = [
    'id', 'site_id', 'name', 'kind', 'energy_kwh', 'duration_hours', 'car_settings', 'size',
    'action_verb', 'symbol', 'sort_order', 'is_selected', 'is_last_ev',
] as const satisfies readonly (keyof RawSiteLoadProfileRow)[];
const INSERT_COLUMNS = insertColumns.join(', ');
const columns = [...insertColumns, 'created_at', 'updated_at'];
export const SELECT_COLUMNS = columns.join(', ');
export const JOINED_JOB_COLUMNS = columns.map(column => `p.${column}`).join(', ');

export async function readOrdered(client: PoolClient | Pool, siteId: string): Promise<SiteLoadProfile[]> {
    const res = await client.query<RawSiteLoadProfileRow>(
        `SELECT ${SELECT_COLUMNS}
         FROM "SiteLoadProfile"
         WHERE site_id = $1
         ORDER BY sort_order ASC, created_at ASC`,
        [siteId],
    );
    return res.rows.map(mapRow);
}

export async function insertJob(client: PoolClient, siteId: string, job: SiteLoadProfile, seed = false) {
    const result = await client.query<RawSiteLoadProfileRow>(
        `INSERT INTO "SiteLoadProfile" (${INSERT_COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)
         ${seed ? 'ON CONFLICT (site_id, id) DO NOTHING' : 'RETURNING ' + SELECT_COLUMNS}`,
        [
            job.id, siteId, job.name, job.kind, job.energyKwh, job.durationHours,
            job.carSettings ? JSON.stringify(job.carSettings) : null,
            job.size ?? null, job.actionVerb ?? null, job.symbol ?? null,
            job.sortOrder, job.isSelected, job.isLastEv,
        ],
    );
    return result.rows[0];
}

// A lone car used to receive untagged events without a saved preference.
// Carry that assignment forward only when the owner hasn't made an explicit choice.
export async function preserveCalendarDefault(client: PoolClient, siteId: string, cars: SiteLoadProfile[]) {
    if (cars.length !== 1 || cars[0].carSettings?.isDefaultCalendarCar != null) return;
    await client.query(
        `UPDATE "SiteLoadProfile"
         SET car_settings = jsonb_set(car_settings, '{isDefaultCalendarCar}', 'true'::jsonb),
             updated_at = now()
         WHERE site_id = $1 AND id = $2 AND NOT (car_settings ? 'isDefaultCalendarCar')`,
        [siteId, cars[0].id],
    );
}

export async function clearOtherCalendarDefaults(client: PoolClient, siteId: string, jobId: string) {
    await client.query(
        `UPDATE "SiteLoadProfile"
         SET car_settings = jsonb_set(car_settings, '{isDefaultCalendarCar}', 'false'::jsonb, false),
             updated_at = now()
         WHERE site_id = $1 AND id <> $2 AND kind = 'car' AND car_settings->>'isDefaultCalendarCar' = 'true'`,
        [siteId, jobId],
    );
}
