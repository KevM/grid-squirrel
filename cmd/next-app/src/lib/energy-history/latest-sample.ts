import type { PoolClient } from 'pg';
import type { EnergyDayRecord } from './compact-day-record';
import type { LatestEnergySnapshot } from './history-reader';
import { verifyLatestMetadata } from './compact-latest-metadata';
import { checksumHexSql } from '../history-archive/checksum-columns';
import { detailColumns, type DetailArchiveRecord } from './archive-detail';
import { HAS_SAMPLES_SQL, MODERN_METADATA_SQL } from './day-sql';

export type Candidate<T> = { projected: T } | { detail: DetailArchiveRecord };

type LatestArchiveRecord = Pick<EnergyDayRecord,
    'site_id' | 'day_start' | 'day_end' | 'format_version' | 'metadata_version' |
    'checksum' | 'latest_metadata' | 'latest_checksum' | 'archive_object'>;

// Both projections must look at exactly the same non-empty days, newest first.
const candidateDays = `FROM "EnergyDayArchive"
    WHERE site_id=$1 AND day_start<=$2 AND ${HAS_SAMPLES_SQL()}
    ORDER BY day_start DESC LIMIT 1 OFFSET $3`;

async function detail(client: PoolClient, siteId: string, day: Date) {
    const result = await client.query<DetailArchiveRecord>(
        `SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2`,
        [siteId, day],
    );
    return { detail: result.rows[0] };
}

export async function energyCandidate(
    client: PoolClient, siteId: string, asOf: Date, index: number,
): Promise<Candidate<LatestEnergySnapshot> | null> {
    const { rows: [day] } = await client.query<LatestArchiveRecord>(
        `SELECT site_id,day_start,day_end,format_version,metadata_version,
            ${checksumHexSql('checksum')} AS checksum,latest_metadata,
            ${checksumHexSql('latest_checksum')} AS latest_checksum,archive_object
            ${candidateDays}`, [siteId, asOf, index]);
    if (!day) return null;

    // Archiving intentionally drops both projection fields. A partial projection is corrupt.
    if (day.latest_metadata === null && day.latest_checksum === null && day.archive_object !== null) {
        return detail(client, siteId, day.day_start);
    }
    if (day.format_version !== 2 || day.metadata_version !== 3 || !day.latest_metadata || !day.latest_checksum) {
        throw new Error('Latest metadata mismatch');
    }
    verifyLatestMetadata(day.latest_metadata, day.latest_checksum, {
        siteId: day.site_id, start: new Date(day.day_start), end: new Date(day.day_end), archiveChecksum: day.checksum,
    });
    const { sample } = day.latest_metadata;
    if (sample.timestamp <= +asOf) return { projected: { ...sample, timestamp: new Date(sample.timestamp) } };
    return detail(client, siteId, day.day_start);
}

export async function timestampCandidate(
    client: PoolClient, siteId: string, asOf: Date, index: number,
): Promise<Candidate<Date> | null> {
    const { rows: [day] } = await client.query<{ day_start: Date; last_timestamp: Date | null; verified: boolean }>(
        `SELECT day_start,last_timestamp, CASE WHEN ${MODERN_METADATA_SQL()}
            THEN public.verify_compact_day_metadata(site_id,day_start,false) ELSE false END AS verified
            ${candidateDays}`, [siteId, asOf, index]);
    if (!day) return null;
    if (!day.verified || !day.last_timestamp) throw new Error('Day metadata mismatch');
    if (day.last_timestamp <= asOf) return { projected: new Date(day.last_timestamp) };
    return detail(client, siteId, day.day_start);
}
