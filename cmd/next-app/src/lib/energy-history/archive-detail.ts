import type {EnergyDayRecord} from './compact-day-record';
import { decodeDaySamples, type DayArchive, type EnergySample } from './compact-energy';
import { checksumHexSql } from '../history-archive/checksum-columns';
import { POINTER_COLUMNS_SQL, type PointerColumns } from '../history-archive/payload-resolver';
import { DAY_ATTRIBUTION_SQL } from './day-sql';

type PointerKeys = keyof PointerColumns;
export type DetailArchiveRecord = Pick<EnergyDayRecord, 'site_id'|'day_start'|'day_end'|'revision'|'format_version'|'metadata_version'|'codec'|'axis'|'checksum'|'expected_slots'|'attribution_complete'|'attribution'|PointerKeys>;
/** A row whose payload is in hand: stored inline, or fetched from the object store. */
export type WithPayload<T extends {payload:Buffer|null}> = T & {payload:Buffer};
export const hasPayload=<T extends {payload:Buffer|null}>(row:T):row is WithPayload<T>=>row.payload!==null;
export type ResolvedDetail = WithPayload<DetailArchiveRecord>;
export const detailColumns = `site_id,day_start,day_end,revision,format_version,metadata_version,codec,axis,${checksumHexSql('checksum')} AS checksum,payload,expected_slots,attribution_complete,${DAY_ATTRIBUTION_SQL()} AS attribution,`+POINTER_COLUMNS_SQL;
export const archiveOf=(a:ResolvedDetail):DayArchive=>({codec:a.codec,axis:a.axis,sha256:a.checksum,data:a.payload,expectedSlots:a.expected_slots});

export function decodeSamples(a:ResolvedDetail):EnergySample[] {
    if(a.format_version!==2||a.metadata_version!==3)throw new Error('Unsupported archive version');
    return decodeDaySamples(archiveOf(a),{siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end)});
}
