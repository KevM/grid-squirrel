import { isLocalDatabase } from '../db-ssl';

export const LOCAL_BUCKET = 'pwusage-history-local';
export const LOCAL_PREFIX = 'sandbox/';
export const LOCAL_ENDPOINT = 'http://127.0.0.1:19190';

/** A developer process must never inherit a remote archive destination. */
export function archiveTarget(env: Record<string, string | undefined> = process.env): 'local' | 'disabled' | 'r2' {
  const local = isLocalDatabase(env.DATABASE_URL ?? '');
  if (env.PWUSAGE_LOCAL_ARCHIVE !== undefined) {
    return local && env.PWUSAGE_LOCAL_ARCHIVE === 's3mock' ? 'local' : 'disabled';
  }
  return local || env.NODE_ENV === 'development' ? 'disabled' : 'r2';
}

export function archiveBucket(): string | null {
  switch (archiveTarget()) {
    case 'local': return LOCAL_BUCKET;
    case 'disabled': return null;
    case 'r2': return process.env.R2_HISTORY_BUCKET || null;
  }
}
