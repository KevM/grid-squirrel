import { expect, it, vi } from 'vitest';
import { attemptErasure } from './erasure';

const prefix = 'v1/home/';
const year = prefix + 'year';
const orphan = prefix + 'orphan';
const neighbor = 'v1/home-2/year';
const bucket = 'fixture';

// Script the reservation and reference checks only. No SQL or storage client runs.
type Scenario = 'clean' | 'retained' | 'late-write' | 'stale' | 'foreign' | 'ambiguous'
  | 'late-reference' | 'overdue' | 'proof-invalidated';

function fixture(mode: Scenario) {
  const objects = new Set([year, orphan, neighbor]);
  const order: string[] = [];
  const job = {
    site_id: 'home', bucket, key_prefix: '', attempts: 1,
    objects: [{ bucket, key: mode === 'foreign' ? neighbor : mode === 'ambiguous' ? prefix + '../other' : year }],
  };
  const client = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('FOR UPDATE')) return { rowCount: Number(mode !== 'stale') };
      if (sql.includes('NOT EXISTS') && mode === 'late-reference') return { rowCount: 0 };
      if (sql.includes('SET verified_at')) {
        if (mode === 'proof-invalidated') return { rowCount: 0 };
        order.push('verify');
        return { rowCount: 1, rows: [{ late: mode === 'overdue' }] };
      }
      return { rowCount: 1 };
    }),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(async (sql: string, args: unknown[]) => {
      if (sql.includes('RETURNING id')) return { rows: [job] };
      if (sql.includes('to_regclass')) return { rows: [{ present: false }] };
      if (sql.includes('SET objects')) order.push('saved:' + args[2]);
      if (sql.includes('SET escalate_at')) order.push('escalate');
      return { rowCount: 1 };
    }),
    connect: async () => client,
  };
  const store = {
    bucket,
    async *list(scope: string, options?: { requireErasureEvidence: boolean }) {
      order.push('list:' + scope + ':' + options?.requireErasureEvidence);
      for (const key of objects) if (key.startsWith(scope)) yield key;
    },
    async delete(key: string) {
      order.push('remove:' + key);
      if (mode !== 'retained') objects.delete(key);
    },
    async head(key: string) {
      order.push('check:' + key);
      if (mode === 'late-write') objects.add(prefix + 'new');
      return objects.has(key) ? { size: 1 } : null;
    },
  };
  const run = () => attemptErasure(pool as unknown as Parameters<typeof attemptErasure>[0], 'case', store);
  return { run, order, objects, client };
}

it('saves the union before removal and verifies each key and the whole prefix', async () => {
  const { run, objects, order } = fixture('clean');
  expect(await run()).toBe('verified');
  expect([...objects]).toEqual([neighbor]);
  expect(order).toEqual([
    'list:' + prefix + ':true',
    'saved:' + JSON.stringify([year, orphan].map(key => ({ bucket, key }))),
    'remove:' + year, 'remove:' + orphan,
    'check:' + year, 'check:' + orphan,
    'list:' + prefix + ':true', 'verify',
  ]);
});

it.each(['retained', 'late-write', 'proof-invalidated'] as const)('withholds proof on %s', async mode => {
  const { run, order, client } = fixture(mode);
  expect(await run()).toBe('escalate');
  expect(order).toContain('escalate');
  expect(order).not.toContain('verify');
  expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  expect(client.release).toHaveBeenCalledOnce();
});

it.each(['foreign', 'stale'] as const)('leaves all objects intact on %s work', async mode => {
  const { run, objects, order } = fixture(mode);
  expect(await run()).toBe(mode === 'foreign' ? 'escalate' : 'skipped');
  expect([...objects]).toEqual([year, orphan, neighbor]);
  expect(order).not.toContain('verify');
});

it.each(['ambiguous', 'late-reference'] as const)('blocks removal on %s ownership', async mode => {
  const { run, objects, order } = fixture(mode);
  expect(await run()).toBe('escalate');
  expect([...objects]).toEqual([year, orphan, neighbor]);
  expect(order.some(step => step.startsWith('remove:'))).toBe(false);
});

it('preserves verified proof but escalates completion past the original deadline', async () => {
  const { run, order } = fixture('overdue');
  expect(await run()).toBe('verified-late');
  expect(order).toContain('verify');
});
