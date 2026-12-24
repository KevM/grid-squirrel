// Synthetic model only. No storage, provider, worker or external input adapters.
import { isDeepStrictEqual } from 'node:util';

function controllerManifest() {
  return {
    snapshot: {
      sequence: 40,
      accounts: ['former', 'owner', 'member'],
      grants: [
        { id: 'former-access', account: 'former' },
        { id: 'withdrawn', account: 'member' },
        { id: 'shared-home', account: 'owner' },
      ],
      memberships: [
        { id: 'old-home', account: 'former' },
        { id: 'removed-home', account: 'member' },
        { id: 'kept-home', account: 'owner' },
      ],
      sessions: [
        { id: 'old-login', account: 'former' },
        { id: 'invalid-login', account: 'member' },
        { id: 'kept-login', account: 'owner' },
      ],
      jobs: [
        { id: 'scheduled', account: 'owner', state: 'pending' },
        { id: 'lease', account: 'former', state: 'claimed' },
        { id: 'retry', account: 'member', state: 'retry' },
      ],
      queue: [
        { id: 'reserve', account: 'former', state: 'uncertain' },
        { id: 'rate', account: 'member', state: 'pending' },
      ],
    },
    evidence: {
      independent: true,
      through: 44,
      changes: [
        { sequence: 41, kind: 'delete', id: 'former' },
        { sequence: 42, kind: 'revoke', id: 'withdrawn' },
        { sequence: 43, kind: 'removeMembership', id: 'removed-home' },
        { sequence: 44, kind: 'invalidateSession', id: 'invalid-login' },
      ],
      // Include later work absent from both snapshot queues.
      jobDecisions: [
        { id: 'scheduled', outcome: 'cancelled' },
        { id: 'lease', outcome: 'completed' },
        { id: 'retry', outcome: 'superseded' },
        { id: 'later-job', outcome: 'cancelled' },
      ],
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
const freeze = 44;
const expected = {
  accounts: ['owner', 'member'],
  grants: [{ id: 'shared-home', account: 'owner' }],
  memberships: [{ id: 'kept-home', account: 'owner' }],
  sessions: [{ id: 'kept-login', account: 'owner' }],
  queue: [],
  jobs: [],
  retired: ['reserve', 'rate', 'later'],
  retiredJobs: ['scheduled', 'lease', 'retry', 'later-job'],
};
const hold = Object.freeze({ simulatedRestart: false });

export function fixture() {
  return controllerManifest();
}

// The mock worker permits only the controller's fresh, read-only check.
// A delayed delivery must stay blocked even when its lease expires.
export function canRunCheck(restored, delivery) {
  return isDeepStrictEqual(restored, expected) &&
    isDeepStrictEqual(delivery, { id: 'next-check', kind: 'read', sequence: freeze + 1 });
}

const TERMINAL_OUTCOMES = new Set(['already-applied', 'superseded', 'cancelled', 'completed']);

function collectUniqueIds(entries, validOutcomes) {
  if (!Array.isArray(entries)) return null;
  const ids = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || ids.has(entry.id)) return null;
    if (!validOutcomes.has(entry.outcome)) return null;
    ids.add(entry.id);
  }
  return ids;
}

export function rehearse(input) {
  const { snapshot, evidence } = input ?? {};
  if (!snapshot || !evidence || evidence.independent !== true || evidence.through !== freeze) return hold;
  if (!Array.isArray(snapshot.accounts) || !Array.isArray(snapshot.grants) ||
      !Array.isArray(snapshot.memberships) || !Array.isArray(snapshot.sessions) ||
      !Array.isArray(snapshot.queue) || !Array.isArray(snapshot.jobs) ||
      !Array.isArray(evidence.changes)) return hold;

  // Inventory both queues before deletion, including work issued after restore point.
  const retired = collectUniqueIds(evidence.decisions, TERMINAL_OUTCOMES);
  const retiredJobs = collectUniqueIds(evidence.jobDecisions, TERMINAL_OUTCOMES);
  if (!retired || !retiredJobs) return hold;
  for (const id of retired) {
    if (retiredJobs.has(id)) return hold;
  }
  if (snapshot.queue.some(command => !command?.id || !retired.has(command.id))) return hold;
  if (snapshot.jobs.some(job => !job?.id || !retiredJobs.has(job.id))) return hold;

  const accountSet = new Set(snapshot.accounts);
  if (accountSet.size !== snapshot.accounts.length) return hold;
  const grantIds = new Set(snapshot.grants.map(row => row?.id));
  const membershipIds = new Set(snapshot.memberships.map(row => row?.id));
  const sessionIds = new Set(snapshot.sessions.map(row => row?.id));

  const deleted = new Set();
  const revoked = new Set();
  const removed = new Set();
  const invalidated = new Set();
  let cursor = snapshot.sequence;
  if (!Number.isInteger(cursor)) return hold;
  for (const change of evidence.changes) {
    if (!change || change.sequence !== ++cursor) return hold;
    switch (change.kind) {
      case 'delete':
        if (!accountSet.has(change.id)) return hold;
        deleted.add(change.id);
        break;
      case 'revoke':
        if (!grantIds.has(change.id)) return hold;
        revoked.add(change.id);
        break;
      case 'removeMembership':
        if (!membershipIds.has(change.id)) return hold;
        removed.add(change.id);
        break;
      case 'invalidateSession':
        if (!sessionIds.has(change.id)) return hold;
        invalidated.add(change.id);
        break;
      default: return hold;
    }
  }
  if (cursor !== freeze) return hold;

  const retain = (rows, excluded) =>
    rows.filter(row => !deleted.has(row.account) && !excluded.has(row.id));
  const restored = {
    accounts: snapshot.accounts.filter(id => !deleted.has(id)),
    grants: retain(snapshot.grants, revoked),
    memberships: retain(snapshot.memberships, removed),
    sessions: retain(snapshot.sessions, invalidated),
    queue: snapshot.queue.filter(command => !retired.has(command.id)),
    jobs: snapshot.jobs.filter(job => !retiredJobs.has(job.id)),
    retired: [...retired],
    retiredJobs: [...retiredJobs],
  };
  if (!isDeepStrictEqual(restored, expected)) return hold;

  // Cross-check the complete ordered image after reconciliation so cleanup cannot
  // mask missing/extra pre-cleanup rows or contradictory terminal outcomes.
  const manifest = controllerManifest();
  if (!isDeepStrictEqual(snapshot, manifest.snapshot) ||
      !isDeepStrictEqual(evidence.changes, manifest.evidence.changes) ||
      !isDeepStrictEqual(evidence.decisions, manifest.evidence.decisions) ||
      !isDeepStrictEqual(evidence.jobDecisions, manifest.evidence.jobDecisions)) return hold;

  return { simulatedRestart: true, restored };
}
