import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, rehearse } from './recovery-rehearsal.mjs';

test('preserves shared access, removes deleted and revoked access and retires every write', () => {
  const input = fixture();
  const result = rehearse(input);
  assert.equal(result.simulatedRestart, true);
  assert.equal(result.restored.accounts.includes('former'), false);
  assert.equal(result.restored.accounts.includes('member'), true);
  assert.equal(result.restored.grants.length, 1);
  assert.equal(result.restored.grants[0].id === 'shared-home', true);
  assert.equal(result.restored.queue.length, 0);
  assert.equal(result.restored.retired.length, 3);
  assert.equal(input.snapshot.queue.length, 2);
  assert.equal(rehearse(input).restored.queue.length, 0);
});

const faults = {
  'missing evidence': x => delete x.evidence,
  'unverified source': x => x.evidence.independent = false,
  'stale coverage': x => x.evidence.through--,
  'wrong snapshot': x => x.snapshot.sequence--,
  'missing deletion': x => x.evidence.changes.shift(),
  'missing revocation': x => x.evidence.changes.pop(),
  'duplicate sequence': x => x.evidence.changes[1].sequence--,
  'wrong deletion target': x => x.evidence.changes[0].id = 'member',
  'wrong revocation target': x => x.evidence.changes[1].id = 'other',
  'unknown event': x => x.evidence.changes[0].kind = 'unknown',
  'unexpected access': x => x.snapshot.grants.push({ id: 'extra', account: 'member' }),
  'uncertain outcome': x => x.evidence.decisions[0].outcome = 'timeout',
  'deleted account command unresolved': x => x.evidence.decisions.shift(),
  'post-snapshot command missing': x => x.evidence.decisions.pop(),
  'conflicting outcomes': x => x.evidence.decisions.push({ id: 'rate', outcome: 'cancelled' }),
  'unreviewed queued write': x => x.snapshot.queue.push({ id: 'unknown' }),
  'truncated queue': x => x.snapshot.queue.pop(),
  'changed command owner': x => x.snapshot.queue[0].account = 'owner',
  'missing inventory': x => delete x.snapshot.queue,
};
for (const [name, inject] of Object.entries(faults)) {
  test('hold on ' + name, () => {
    const input = fixture();
    inject(input);
    const result = rehearse(input);
    assert.equal(result.simulatedRestart, false);
    assert.equal('restored' in result, false);
  });
}
