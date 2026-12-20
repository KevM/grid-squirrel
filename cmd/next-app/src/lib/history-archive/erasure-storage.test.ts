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

it.each([{ IsTruncated: true }, { Contents: [{}] }])('rejects incomplete listing evidence', async page => {
  pages.mockReturnValueOnce([page]);
  await expect(store.list('fixture/')[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(ArchiveReadError);
});
