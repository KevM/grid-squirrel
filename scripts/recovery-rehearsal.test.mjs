import test from 'node:test';
import assert from 'node:assert/strict';
import { canRunCheck, fixture, rehearse } from './recovery-rehearsal.mjs';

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

const check = { id: 'next-check', kind: 'read', sequence: 45 };

test('only retained membership and session survive repeated reconciliation', () => {
  const input = fixture();
  for (let attempt = 0; attempt < 2; attempt++) {
    const { restored } = rehearse(input);
    assert.equal(restored.memberships.length, 1);
    assert.equal(restored.memberships[0].id === 'kept-home', true);
    assert.equal(restored.sessions.length, 1);
    assert.equal(restored.sessions[0].id === 'kept-login', true);
    assert.equal(restored.jobs.length, 0);
    assert.equal(restored.retiredJobs.length, 4);
    assert.equal(canRunCheck(restored, check), true);
  }
});

test('mock worker rejects delayed work, unknown deliveries and stale checks', () => {
  const { restored } = rehearse(fixture());
  for (const id of [...restored.retired, ...restored.retiredJobs, 'unknown']) {
    assert.equal(canRunCheck(restored, { ...check, id }), false);
  }
  assert.equal(canRunCheck(restored, { ...check, kind: 'write' }), false);
  assert.equal(canRunCheck(restored, { ...check, sequence: 44 }), false);
  assert.equal(canRunCheck(undefined, check), false);
});

test('reintroduced work or lost retirement records block even the fresh check', () => {
  for (const field of ['jobs', 'queue', 'retired', 'retiredJobs']) {
    const input = fixture();
    const { restored } = rehearse(input);
    restored[field] = input.snapshot[field] ?? [];
    assert.equal(canRunCheck(restored, check), false);
  }
});

const faults = {
  'missing deleted account': x => x.snapshot.accounts.shift(),
  'duplicate deleted account': x => x.snapshot.accounts.push('former'),
  'missing revoked grant': x => x.snapshot.grants.splice(1, 1),
  'extra dependent of deleted account': x => x.snapshot.sessions.push({ id: 'extra', account: 'former' }),
  'wrong membership owner': x => x.snapshot.memberships[1].account = 'owner',
  'missing membership removal': x => x.evidence.changes.splice(2, 1),
  'wrong session invalidation': x => x.evidence.changes[3].id = 'kept-login',
  'swapped event order': x => x.evidence.changes.reverse(),
  'future coverage': x => x.evidence.through++,
  'contradictory terminal command outcome': x => x.evidence.decisions[0].outcome = 'cancelled',
  'missing job inventory': x => delete x.snapshot.jobs,
  'missing claimed job': x => x.snapshot.jobs.splice(1, 1),
  'changed retry state': x => x.snapshot.jobs[2].state = 'pending',
  'unknown scheduled job': x => x.snapshot.jobs.push({ id: 'other' }),
  'missing job evidence': x => delete x.evidence.jobDecisions,
  'unresolved lease': x => x.evidence.jobDecisions[1].outcome = 'unknown',
  'missing later job': x => x.evidence.jobDecisions.pop(),
  'duplicate job decision': x => x.evidence.jobDecisions.push(x.evidence.jobDecisions[0]),
  'command substituted for job': x => x.evidence.jobDecisions[0].id = 'rate',
  'missing evidence': x => delete x.evidence,
  'unverified source': x => x.evidence.independent = false,
  'stale coverage': x => x.evidence.through--,
  'wrong snapshot': x => x.snapshot.sequence--,
  'missing deletion': x => x.evidence.changes.shift(),
  'missing revocation': x => x.evidence.changes.splice(1, 1),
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

test('reloaded state blocks a fresh read if stale access returns after reconciliation', () => {
  const input = fixture();
  const saved = JSON.stringify(rehearse(input).restored);
  assert.equal(canRunCheck(JSON.parse(saved), check), true);

  for (const [field, stale] of [
    ['accounts', 'former'],
    ['grants', 'withdrawn'],
    ['memberships', 'removed-home'],
    ['sessions', 'invalid-login'],
  ]) {
    const restored = JSON.parse(saved);
    const row = input.snapshot[field].find(item => (item.id ?? item) === stale);
    assert.equal(row !== undefined, true);
    restored[field].push(row);
    assert.equal(canRunCheck(restored, check), false, field);
  }
});
