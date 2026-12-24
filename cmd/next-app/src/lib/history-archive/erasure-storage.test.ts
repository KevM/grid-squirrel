import { expect, it, vi } from 'vitest';
import { ArchiveReadError } from './object-store';
import { R2ObjectStore } from './r2-object-store';

const pages = vi.hoisted(() => vi.fn());
vi.mock('@aws-sdk/client-s3', () => ({
  HeadObjectCommand: class {},
  paginateListObjectsV2: pages,
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({}));

// Exercise response handling without constructing a provider client.
const send = vi.fn();
const store: R2ObjectStore = Object.assign(Object.create(R2ObjectStore.prototype), { send, bucket: 'fixture' });

it('requires an HTTP 404 for absence even if a lookup error is named NotFound', async () => {
  send.mockRejectedValueOnce({ name: 'NotFound' })
    .mockRejectedValueOnce({ name: 'NotFound', $metadata: { httpStatusCode: 503 } })
    .mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
  await expect(store.head('fixture')).rejects.toBeInstanceOf(ArchiveReadError);
  await expect(store.head('fixture')).rejects.toBeInstanceOf(ArchiveReadError);
  await expect(store.head('fixture')).resolves.toBeNull();
});

async function listingAccepted() {
  try {
    for await (const key of store.list('fixture/', { requireErasureEvidence: true })) void key;
    return true;
  } catch (error) {
    if (!(error instanceof ArchiveReadError)) throw error;
    return false;
  }
}

it('requires complete, consistent pages before certifying absence', async () => {
  const empty = { Name: 'fixture', Prefix: 'fixture/', KeyCount: 0, IsTruncated: false };
  const first = { ...empty, IsTruncated: true, NextContinuationToken: 'next' };
  for (const listing of [
    [], [{}], [{ IsTruncated: false }],
    [{ ...empty, Name: undefined }], [{ ...empty, Prefix: undefined }],
    [{ ...empty, IsTruncated: undefined }], [{ ...empty, KeyCount: undefined }],
    [{ ...empty, StartAfter: 'fixture/a' }], [{ ...empty, ContinuationToken: 'unrequested' }],
    [first, empty], [first, { ...empty, ContinuationToken: 'wrong' }],
    [{ ...empty, Name: 'different' }], [{ ...empty, Prefix: 'other/' }],
    [{ ...empty, CommonPrefixes: [{ Prefix: 'fixture/sub/' }] }],
    [{ ...empty, KeyCount: 1 }], [{ ...empty, IsTruncated: true }], [first],
    [{ ...empty, KeyCount: 1, Contents: [{}] }],
    [{ ...empty, Contents: [{ Key: 'fixture/a' }] }],
  ]) {
    pages.mockReturnValueOnce(listing);
    expect(await listingAccepted()).toBe(false);
  }
  pages.mockReturnValueOnce([empty]);
  expect(await listingAccepted()).toBe(true);
  pages.mockReturnValueOnce([{ ...first, KeyCount: 1, Contents: [{ Key: 'fixture/a' }] },
    { ...empty, ContinuationToken: 'next' }]);
  expect(await listingAccepted()).toBe(true);
});

it('delivers every key across full pages and a one-key terminal page', async () => {
  const keys = Array.from({ length: 2001 }, (_, index) => 'fixture/' + index);
  pages.mockReturnValueOnce([0, 1000, 2000].map(offset => {
    const Contents = keys.slice(offset, offset + 1000).map(Key => ({ Key }));
    return {
      Name: 'fixture', Prefix: 'fixture/', Contents, KeyCount: Contents.length,
      ContinuationToken: offset ? String(offset) : undefined,
      IsTruncated: offset < 2000, NextContinuationToken: offset < 2000 ? String(offset + 1000) : undefined,
    };
  }));
  const listed = [];
  for await (const key of store.list('fixture/', { requireErasureEvidence: true })) listed.push(key);
  expect(listed).toEqual(keys);
});
