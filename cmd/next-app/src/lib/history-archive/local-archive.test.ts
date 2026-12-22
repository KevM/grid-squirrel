import { afterEach, describe, expect, it, vi } from 'vitest';
import { archiveBucket, archiveTarget, LOCAL_BUCKET, LOCAL_PREFIX } from './local-archive';
import { archiveKeyPrefix, objectStoreFromEnv } from './config';
import { assertBucketMatchesDatabase } from './bucket-guard';

afterEach(() => vi.unstubAllEnvs());

describe('sandbox archive isolation', () => {
  it('requires a local database and an explicit choice, never a remote fallback', () => {
    for (const hostname of ['127.0.0.1', 'localhost', '[::1]']) {
      const env = { DATABASE_URL: new URL('http://' + hostname).href };
      expect(archiveTarget(env)).toBe('disabled');
      expect(archiveTarget({ ...env, PWUSAGE_LOCAL_ARCHIVE: 's3mock' })).toBe('local');
      expect(archiveTarget({ ...env, PWUSAGE_LOCAL_ARCHIVE: 'other' })).toBe('disabled');
    }
    expect(archiveTarget({ NODE_ENV: 'development' })).toBe('disabled');
    expect(archiveTarget({ PWUSAGE_LOCAL_ARCHIVE: 's3mock' })).toBe('disabled');
    expect(archiveTarget({ NODE_ENV: 'production' })).toBe('r2');
  });

  it('pins storage and erasure scope despite conflicting settings', async () => {
    vi.stubEnv('DATABASE_URL', 'http://localhost');
    vi.stubEnv('R2_HISTORY_BUCKET', 'wrong');
    vi.stubEnv('HISTORY_ARCHIVE_KEY_PREFIX', 'wrong/');
    expect(objectStoreFromEnv() === null).toBe(true);
    vi.stubEnv('PWUSAGE_LOCAL_ARCHIVE', 's3mock');
    expect(objectStoreFromEnv()?.bucket === LOCAL_BUCKET).toBe(true);
    expect(archiveBucket() === LOCAL_BUCKET).toBe(true);
    expect(archiveKeyPrefix() === LOCAL_PREFIX).toBe(true);
    const pool = { query: vi.fn() };
    await assertBucketMatchesDatabase(pool, { bucket: LOCAL_BUCKET }, LOCAL_PREFIX);
    await expect(assertBucketMatchesDatabase(pool, { bucket: 'wrong' }, LOCAL_PREFIX)).rejects.toThrow(/scope/);
    await expect(assertBucketMatchesDatabase(pool, { bucket: LOCAL_BUCKET }, 'dev/')).rejects.toThrow(/scope/);
    await expect(assertBucketMatchesDatabase(pool, { bucket: LOCAL_BUCKET }, LOCAL_PREFIX, {})).rejects.toThrow(/scope/);
  });
});
