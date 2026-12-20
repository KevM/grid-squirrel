// Synthetic model only. No storage, provider, worker or external input adapters.
import { isDeepStrictEqual } from 'node:util';

export function fixture() {
  return {
    snapshot: {
      sequence: 40,
      accounts: ['former', 'owner', 'member'],
      grants: [
        { id: 'former-access', account: 'former' },
        { id: 'withdrawn', account: 'member' },
        { id: 'shared-home', account: 'owner' },
      ],
      queue: [
        { id: 'reserve', account: 'former', state: 'uncertain' },
        { id: 'rate', account: 'member', state: 'pending' },
      ],
    },
    evidence: {
      independent: true,
      through: 42,
      changes: [
        { sequence: 41, kind: 'delete', id: 'former' },
        { sequence: 42, kind: 'revoke', id: 'withdrawn' },
      ],
      // Include a command sent after the snapshot, absent from its queue.
      decisions: [
        { id: 'reserve', outcome: 'already-applied' },
        { id: 'rate', outcome: 'superseded' },
        { id: 'later', outcome: 'cancelled' },
      ],
    },
  };
}

// Controller's independent expectations at the simulated write freeze.
// Never infer completeness from the surviving rows or the last event received.
const freeze = 42;
const expected = {
  accounts: ['owner', 'member'],
  grants: [{ id: 'shared-home', account: 'owner' }],
  queue: [],
  retired: ['reserve', 'rate', 'later'],
};
const queuedAtSnapshot = [
  { id: 'reserve', account: 'former', state: 'uncertain' },
  { id: 'rate', account: 'member', state: 'pending' },
];
const hold = Object.freeze({ simulatedRestart: false });

export function rehearse(input) {
  const { snapshot, evidence } = input ?? {};
  if (snapshot?.sequence !== 40 || evidence?.independent !== true ||
      evidence.through !== freeze || !Array.isArray(evidence.changes) ||
      !Array.isArray(evidence.decisions) ||
      !Array.isArray(snapshot.accounts) || !Array.isArray(snapshot.grants) ||
      !isDeepStrictEqual(snapshot.queue, queuedAtSnapshot)) return hold;

  const deleted = new Set();
  const revoked = new Set();
  let cursor = snapshot.sequence;
  for (const change of evidence.changes) {
    if (change?.sequence !== ++cursor || typeof change.id !== 'string') return hold;
    if (change.kind === 'delete') deleted.add(change.id);
    else if (change.kind === 'revoke') revoked.add(change.id);
    else return hold;
  }
  if (cursor !== freeze) return hold;

  // Inventory commands before removing accounts. Never retry a recovered write.
  const retired = new Set();
  for (const decision of evidence.decisions) {
    if (!['already-applied', 'superseded', 'cancelled'].includes(decision?.outcome) ||
        retired.has(decision.id)) return hold;
    retired.add(decision.id);
  }
  if (snapshot.queue.some(command => !retired.has(command?.id)) ||
      snapshot.grants.some(grant => !grant?.id || !grant.account)) return hold;

  const restored = {
    accounts: snapshot.accounts.filter(id => !deleted.has(id)),
    grants: snapshot.grants.filter(g => !deleted.has(g.account) && !revoked.has(g.id)),
    queue: snapshot.queue.filter(command => !retired.has(command.id)),
    retired: [...retired],
  };
  if (!isDeepStrictEqual(restored, expected)) return hold;
  return { simulatedRestart: true, restored };
}
