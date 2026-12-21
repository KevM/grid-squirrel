import type { attemptErasure } from '../src/lib/history-archive/erasure';

type Retry = (id: string) => ReturnType<typeof attemptErasure>;

// Explicit single-case operation. Never enumerate homes or override retry fences.
export async function retryArchiveErasure(args: string[], retry: Retry) {
  const loadConfiguration = args[0] === '--load-operator-env';
  const [flag, id, ...extra] = loadConfiguration ? args.slice(1) : args;
  if (extra.length || !id || flag !== '--retry' ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return 'invalid';
  // Never load local files on import, invalid input or an injected-configuration run.
  if (loadConfiguration) await import('./bootstrap-env');
  return retry(id);
}

if (process.argv[1]?.endsWith('/retry-archive-erasure.ts')) {
  void retryArchiveErasure(process.argv.slice(2), async id => {
    const { attemptErasure } = await import('../src/lib/history-archive/erasure');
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
    console.log(outcome === 'invalid' ? 'Usage: [--load-operator-env] --retry <case-uuid>' : outcome);
    if (outcome === 'verified-late') {
      console.error('Erasure verified after its deadline. Escalate the delay. Do not retry.');
    }
    if (outcome !== 'verified') process.exitCode = 1;
  }).catch(() => {
    console.error('Archive retry failed. Check the erasure record before retrying.');
    process.exitCode = 1;
  });
}
