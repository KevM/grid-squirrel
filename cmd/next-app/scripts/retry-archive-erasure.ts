import { attemptErasure } from '../src/lib/history-archive/erasure';

type Retry = (id: string) => ReturnType<typeof attemptErasure>;

// Explicit single-case operation. Never enumerate homes or override retry fences.
export async function retryArchiveErasure(args: string[], retry: Retry) {
  const [flag, id] = args;
  if (args.length !== 2 || flag !== '--retry' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return 'invalid';
  return retry(id);
}

if (process.argv[1]?.endsWith('/retry-archive-erasure.ts')) {
  void retryArchiveErasure(process.argv.slice(2), async id => {
    const { objectStoreFromEnv } = await import('../src/lib/history-archive/config');
    const store = objectStoreFromEnv();
    if (!store) throw new Error('Archive storage unavailable');
    const { pool } = await import('../src/lib/db');
    try {
      return await attemptErasure(pool, id, store);
    } finally {
      await pool.end();
    }
  }).then(outcome => {
    console.log(outcome === 'invalid' ? 'Expected --retry followed by one erasure UUID' : outcome);
    if (outcome !== 'verified') process.exitCode = 1;
  }).catch(() => {
    console.error('Archive retry failed. Check the erasure record before retrying.');
    process.exitCode = 1;
  });
}
