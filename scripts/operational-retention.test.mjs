import assert from 'node:assert/strict';
import test from 'node:test';
import { dryRun } from './operational-retention.mjs';

const day = 86_400_000;
const now = Date.UTC(2026, 11, 21); // Monday
const run = overrides => dryRun({ now, backups: [], contacts: [], records: [], ...overrides });
const copy = (kind, age) => ({
  kind, createdAt: now - age * day, uploadedAt: now - age * day, uploadVerified: true,
});

test('age is independent of re-upload, count, and legacy manual review', () => {
  for (const kind of ['daily', 'pre-migration', 'legacy-root', 'legacy-weekly', 'pitr', 'archive-version']) {
    const { backups: [row] } = run({ backups: [{ ...copy(kind, 90), uploadedAt: now }] });
    assert.ok(row.findings.includes('ageLimitReached'));
    if (kind.startsWith('legacy')) assert.ok(row.findings.includes('manualInventoryReview'));
    assert.ok(!run({ backups: [copy(kind, 89)] }).backups[0].findings.includes('ageLimitReached'));
  }
});

test('newest 14 and eight older Monday weeks, independently newest ten pre-migration', () => {
  const daily = Array.from({ length: 72 }, (_, i) => copy('daily', i));
  const migrations = Array.from({ length: 11 }, (_, i) => copy('pre-migration', i));
  const result = run({ backups: [...daily, ...migrations].reverse() });
  const kept = result.backups.reverse().filter(row => !row.findings.length);
  assert.equal(kept.filter(row => row.kind === 'pre-migration').length, 10);
  assert.ok(result.backups.at(-1).findings.includes('countLimitReached'));
  assert.deepEqual(kept.filter(row => row.kind === 'daily').map(row => 82 - row.index),
    [...Array.from({ length: 14 }, (_, i) => i), 15, 22, 29, 36, 43, 50, 57, 64]);
});

test('missing recovery evidence remains visible independently of age violations', () => {
  const evidence = {
    inventoryComplete: true, authorizedOperatorsOnly: true, coverageConfirmed: true,
    isolatedRestoreRehearsed: true, deletionsReconciled: true, revocationsReconciled: true,
    pendingCommandsReviewed: true, historicalReplayBlocked: true, jobsPausedDuringRestore: true,
  };
  const backups = [copy('daily', 0.25)];
  assert.equal(run({ backups, evidence }).recoveryGaps.length, 0);
  for (const key of Object.keys(evidence)) {
    assert.ok(run({ backups, evidence: { ...evidence, [key]: false } }).recoveryGaps.includes(key));
  }
  for (const backup of [copy('daily', 1), { ...copy('daily', 0), uploadVerified: false }]) {
    assert.ok(run({ backups: [backup], evidence }).recoveryGaps.includes('daily:freshVerifiedUploadMissing'));
  }
});

test('failure, missing run and successful but incomplete sync never reset the deletion clock', () => {
  const deletedAt = now - day;
  const result = run({ contacts: [
    { deletedAt: deletedAt + 1, lastFailureAt: now },
    { deletedAt, lastSuccessAt: deletedAt - 1 },
    { deletedAt, lastSuccessAt: now, unsubscribed: true },
    { deletedAt, lastFailureAt: now },
  ] });
  assert.equal(result.suppression, 'pendingPrivacyReview');
  assert.deepEqual(result.contacts, [
    ['syncFailureReview', 'removeAtNextSuccessfulSync'],
    ['removeAtNextSuccessfulSync', 'escalateIncompleteRemoval'],
    ['missedSuccessfulSync', 'escalateIncompleteRemoval'],
    ['syncFailureReview', 'removeAtNextSuccessfulSync', 'escalateIncompleteRemoval'],
  ]);
});

test('provider caps use original clocks, including exports and shorter limits', () => {
  for (const [kind, field, days] of [
    ['delivery', 'sentAt', 30], ['vercel', 'ingestedAt', 1],
    ['axiom', 'ingestedAt', 30], ['support', 'closedAt', 90],
  ]) {
    const row = { kind, [field]: now - days * day, operationalSupportOnly: true };
    const result = run({ records: [
      { ...row, shorterLimitMs: 200 * day, exportedAt: now },
      { ...row, [field]: row[field] + 1 },
      { ...row, [field]: now - 1000, shorterLimitMs: 1000 },
    ] });
    assert.deepEqual(result.records.map(r => r.findings), [['ageLimitReached'], [], ['ageLimitReached']]);
  }
  assert.ok(run({ records: [{ kind: 'delivery', sentAt: now }] })
    .records[0].findings.includes('deliveryPurposeReview'));
});

test('open cases get monthly review including short months, never closure expiry', () => {
  const row = { kind: 'support', openedAt: Date.UTC(2026, 0, 31), closedAt: null };
  const result = run({ now: Date.UTC(2026, 1, 28), records: [row, { ...row, lastReviewedAt: Date.UTC(2026, 1, 1) }] });
  assert.deepEqual(result.records.map(r => r.findings), [['openCaseReviewDue'], []]);
});

test('exceptions require all attestations, ordered dates, review and purge verification', () => {
  const hold = {
    purposeDocumented: true, minimumFields: true, namedCustodian: true,
    restrictedAccess: true, reviewAt: now + 1, expiresAt: now + 2,
  };
  const check = exception => run({ records: [{ kind: 'axiom', ingestedAt: now - 31 * day, exception }] })
    .records[0].findings;
  for (const key of Object.keys(hold)) {
    assert.ok(check({ ...hold, [key]: undefined }).includes('invalidException'));
  }
  assert.ok(check({ ...hold, reviewAt: now + 3 }).includes('invalidException'));
  assert.deepEqual(check(hold), ['ageLimitReached', 'documentedException']);
  assert.ok(check({ ...hold, reviewAt: now }).includes('exceptionReviewDue'));
  assert.ok(check({ ...hold, reviewAt: now, expiresAt: now }).includes('verifyPurgeAtExpiry'));
});

test('invalid evidence fails closed and arbitrary metadata never appears in the report', () => {
  for (const row of [{ kind: 'support' }, { kind: 'unknown' }, { kind: 'vercel', ingestedAt: now + 1 }]) {
    assert.throws(() => run({ records: [row] }), /Invalid synthetic retention evidence/);
  }
  const result = run({ records: [{ kind: 'vercel', ingestedAt: now, extra: 'fixture-marker' }] });
  assert.ok(result.dryRun && !JSON.stringify(result).includes('fixture-marker'));
});

test('incomplete documentation cannot hide an expired preservation deadline', () => {
  const result = run({ records: [{ kind: 'support', closedAt: now, exception: { expiresAt: now } }] });
  assert.deepEqual(result.records[0].findings, ['invalidException', 'verifyPurgeAtExpiry']);
});
