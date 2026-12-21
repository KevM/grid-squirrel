// Decisions 9, 10 and 12. Synthetic metadata only, UTC epoch milliseconds.
// Run with Node 26 for a fixed demonstration. No file, provider or action adapters.
import { BACKUP_KINDS } from '../cmd/next-app/scripts/db-backup-kinds.ts';

const DAY = 86_400_000;
const limits = {
  delivery: ['sentAt', 30],
  vercel: ['ingestedAt', 1],
  axiom: ['ingestedAt', 30],
  support: ['closedAt', 90],
};
const recoveryChecks = [
  'inventoryComplete', 'authorizedOperatorsOnly', 'coverageConfirmed',
  'isolatedRestoreRehearsed', 'deletionsReconciled', 'revocationsReconciled',
  'pendingCommandsReviewed', 'historicalReplayBlocked', 'jobsPausedDuringRestore',
];

function requireEvidence(condition) {
  if (!condition) throw new Error('Invalid synthetic retention evidence');
}

function timestamp(value, end = 8.64e15) {
  requireEvidence(Number.isSafeInteger(value) && value >= 0 && value <= end);
  return value;
}

function ageCheck(row, start, days, now, findings) {
  const cap = row.shorterLimitMs === undefined ? days * DAY
    : Math.min(days * DAY, timestamp(row.shorterLimitMs));
  if (now - timestamp(start, now) >= cap) findings.push('ageLimitReached');
}

function backupReport(copies, now, recovery) {
  const rows = copies.map((copy, index) => {
    const { kind, createdAt, uploadedAt } = copy;
    requireEvidence(typeof kind === 'string');
    const findings = [];
    timestamp(createdAt, now);
    const oldest = kind === 'pitr' && copy.from !== undefined ? timestamp(copy.from, createdAt) : createdAt;
    ageCheck(copy, oldest, 90, now, findings);
    if (Object.hasOwn(BACKUP_KINDS, kind)) {
      requireEvidence(timestamp(uploadedAt, now) >= createdAt);
    } else {
      requireEvidence(['legacy-root', 'legacy-weekly', 'pitr', 'archive-version'].includes(kind));
      findings.push('manualInventoryReview');
    }
    return { index, kind, findings };
  });

  // Mirror the workflow's upload ordering. For ties supply rows in descending
  // pathname order upstream, without including any paths in the fixture.
  for (const [kind, { keep, keepWeekly = 0 }] of Object.entries(BACKUP_KINDS)) {
    const inventory = rows.filter(row => row.kind === kind);
    // Apply the creation ceiling before allocating any count or weekly slot.
    const group = inventory.filter(row => !row.findings.includes('ageLimitReached'))
      .sort((a, b) => copies[b.index].uploadedAt - copies[a.index].uploadedAt);
    if (!group.length) {
      if (inventory.length || kind === 'daily') recovery.push(kind + ':freshVerifiedUploadMissing');
      continue;
    }
    const newest = copies[group[0].index];
    if (newest.uploadVerified !== true || now - newest.createdAt > DAY / 4 || now - newest.uploadedAt > DAY / 4) {
      recovery.push(kind + ':freshVerifiedUploadMissing');
    }
    const weeks = new Set();
    let remaining = keepWeekly;
    for (const [rank, row] of group.entries()) {
      // Epoch was Thursday, three days after UTC Monday.
      const week = Math.floor((copies[row.index].uploadedAt + 3 * DAY) / (7 * DAY));
      if (rank >= keep) {
        if (!remaining || weeks.has(week)) {
          row.findings.push('countLimitReached');
          continue;
        }
        remaining--;
      }
      weeks.add(week);
    }
  }
  return rows;
}

// Require continuous verified PITR across the operator's required window.
// Independent dumps cannot bridge a gap in the transaction history.
function coversWindow(rows, copies, start, now) {
  const latest = now - 5 * 60_000;
  if (!Number.isSafeInteger(start) || start < 0 || start >= latest) return false;
  const intervals = rows.filter(row => row.kind === 'pitr' && !row.findings.includes('ageLimitReached'))
    .map(row => copies[row.index])
    .filter(copy => copy.restoreVerified === true && Number.isSafeInteger(copy.from) &&
      Number.isSafeInteger(copy.through) && copy.from >= 0 && copy.from <= copy.through &&
      copy.through <= copy.createdAt)
    .sort((a, b) => a.from - b.from);
  let through = start;
  for (const interval of intervals) {
    if (interval.from > through) break;
    through = Math.max(through, interval.through);
  }
  return through >= latest;
}

// Compare a complete independent manifest with isolated post-restore readback.
// Synthetic keys only. No identifiers leave this check.
function reconciled(state, now) {
  if (state?.completeThrough !== now || state.isolated !== true ||
      state.jobsPaused !== true || state.outboundDisabled !== true) return false;
  const { deleted, restoredRecords, revoked, usableAccess, historicalCommands, quarantined, runnable } = state;
  const { expectedRecords, expectedAccess, verifiedEmpty } = state;
  const inventories = { deleted, restoredRecords, revoked, usableAccess, historicalCommands,
    quarantined, runnable, expectedRecords, expectedAccess };
  if (!Array.isArray(verifiedEmpty) || !Object.entries(inventories).every(([name, keys]) =>
    Array.isArray(keys) && (keys.length || verifiedEmpty.includes(name)) &&
    keys.every(key => typeof key === 'string' && key.length && key.trim() === key) &&
    new Set(keys).size === keys.length)) return false;
  const records = new Set(restoredRecords);
  const access = new Set(usableAccess);
  const blocked = new Set(quarantined);
  return records.size === expectedRecords.length && expectedRecords.every(key => records.has(key)) &&
    access.size === expectedAccess.length && expectedAccess.every(key => access.has(key)) &&
    !deleted.some(key => records.has(key)) && !revoked.some(key => access.has(key)) &&
    runnable.length === 0 && historicalCommands.every(key => blocked.has(key));
}

function contactReport(contact, now) {
  // One row per departed contact still present, including unsubscribed contacts.
  const deleted = timestamp(contact.deletedAt, now);
  const findings = [];
  if (contact.lastFailureAt != null && timestamp(contact.lastFailureAt, now) >= deleted) {
    findings.push('syncFailureReview');
  }
  if (contact.lastSuccessAt != null && timestamp(contact.lastSuccessAt, now) >= deleted) {
    findings.push('missedSuccessfulSync');
  } else {
    findings.push('removeAtNextSuccessfulSync');
  }
  if (now - deleted >= DAY) findings.push('escalateIncompleteRemoval');
  return findings;
}

function exceptionReview(hold, now) {
  if (!hold || !['purposeDocumented', 'minimumFields', 'namedCustodian', 'restrictedAccess']
    .every(key => hold[key] === true)) return 'invalidException';
  const { reviewAt, expiresAt } = hold;
  if (![reviewAt, expiresAt].every(t => Number.isSafeInteger(t) && t >= 0 && t <= 8.64e15)
      || reviewAt > expiresAt) return 'invalidException';
  if (now >= expiresAt) return 'verifyPurgeAtExpiry';
  return now >= reviewAt ? 'exceptionReviewDue' : 'documentedException';
}

function nextMonth(time) {
  const date = new Date(time);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + 2, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  return date.getTime();
}

function recordReport(row, now) {
  const findings = [];
  requireEvidence(typeof row.kind === 'string' && Object.hasOwn(limits, row.kind));
  const [field, days] = limits[row.kind];
  if (row.kind === 'support' && row.closedAt === null) {
    const opened = timestamp(row.openedAt, now);
    const reviewed = timestamp(row.lastReviewedAt ?? opened, now);
    requireEvidence(reviewed >= opened);
    if (now >= nextMonth(reviewed)) findings.push('openCaseReviewDue');
  } else {
    ageCheck(row, row[field], days, now, findings);
  }
  if (row.kind === 'delivery' && row.operationalSupportOnly !== true) {
    findings.push('deliveryPurposeReview');
  }
  // Keep the original cap visible even for exceptional preservation.
  if (row.exception !== undefined) {
    requireEvidence(row.kind !== 'delivery');
    const status = exceptionReview(row.exception, now);
    findings.push(status);
    // Missing documentation must never hide an elapsed purge deadline.
    const expiry = row.exception?.expiresAt;
    if (status === 'invalidException' && Number.isSafeInteger(expiry) && expiry <= now) {
      findings.push('verifyPurgeAtExpiry');
    }
  }
  return { kind: row.kind, findings };
}

// Include provider copies and exports as separate rows with original timestamps.
// Evidence flags describe a rehearsal. No report grants permission to prune or restart.
export function dryRun({ now, backups, contacts, records, evidence = {}, recovery }) {
  timestamp(now);
  const recoveryGaps = recoveryChecks.filter(key => evidence[key] !== true);
  const rows = backupReport(backups, now, recoveryGaps);
  if (!coversWindow(rows, backups, recovery?.windowFrom, now)) recoveryGaps.push('recoveryWindowIncomplete');
  if (!reconciled(recovery?.restore, now)) recoveryGaps.push('restoreMismatch');
  return {
    dryRun: true,
    pruningEnabled: false,
    restartEnabled: false,
    suppression: 'pendingPrivacyReview',
    backups: rows,
    recoveryGaps,
    contacts: contacts.map(row => contactReport(row, now)),
    records: records.map(row => recordReport(row, now)),
  };
}

if (import.meta.main) {
  const now = Date.UTC(2026, 11, 20);
  console.log(JSON.stringify(dryRun({
    now,
    backups: [
      { kind: 'legacy-weekly', createdAt: now - 95 * DAY },
      { kind: 'pre-migration', createdAt: now - 90 * DAY, uploadedAt: now },
    ],
    contacts: [{ deletedAt: now - DAY, lastFailureAt: now }],
    records: [
      { kind: 'delivery', sentAt: now - 30 * DAY, operationalSupportOnly: true },
      { kind: 'vercel', ingestedAt: now - DAY },
      { kind: 'axiom', ingestedAt: now - 30 * DAY },
      { kind: 'support', closedAt: now - 90 * DAY },
    ],
  }), null, 2));
}
