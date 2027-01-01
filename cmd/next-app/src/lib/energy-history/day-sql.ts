import { checksumHexSql } from '../history-archive/checksum-columns';

/** The current sample/metadata format, with a verifiable day digest. */
export const MODERN_METADATA_SQL = (alias = '') =>
    `${alias}format_version=2 AND ${alias}metadata_version=3 AND ${checksumHexSql('metadata_checksum', alias)} IS NOT NULL`;

export const SETTLED_ARCHIVE_DAY_SQL = `(${MODERN_METADATA_SQL('a.')} AND a.status IN ('complete','gapped'))`;

/**
 * Archive rows that hold samples. An `empty` day record (Tesla answered the day with
 * no samples) has no payload, digest, projection or summaries: readers treat it as
 * "checked, no data" by skipping it.
 */
export const HAS_SAMPLES_SQL = (alias = '') => `${alias}status IS DISTINCT FROM 'empty'`;

/**
 * A row's segment timeline: inline on rows written before `DayAttribution`, otherwise shared by content
 * through `attribution_id` (migration 20261201120542_day_row_footprint). Read it only through this.
 */
export const DAY_ATTRIBUTION_SQL = (alias = '') => `public.day_attribution_of(${alias}attribution,${alias}attribution_id)`;
