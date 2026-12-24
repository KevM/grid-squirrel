// Fictional clocks only. No input adapters, delivery, restore or release decision.
import assert from 'node:assert/strict';
import test from 'node:test';

// Minutes from disruption, per recovery-rehearsal.md. Null requires a rebuild.
const targets = {
  battery: [5, 30],
  accounts: [60, 240],
  settings: [60, 240],
  history: [1440, 2880],
  derived: [null, 2880],
};

function withinTarget(service, { clean, detected, frozen, checked, accepted, reports, forecasts }) {
  const [loss, duration] = targets[service];
  const clock = [0, detected, frozen, checked, accepted];
  if (!clock.every((time, i) => Number.isFinite(time) && (!i || time >= clock[i - 1]))) return false;
  if (accepted > duration) return false;
  if (loss === null) return reports === true && forecasts === true;
  return Number.isFinite(clean) && clean <= 0 && -clean <= loss;
}

for (const [service, [loss, duration]] of Object.entries(targets)) {
  test(service + ' includes detection, freeze and review up to the deadline', () => {
    const row = { detected: 2, frozen: 4, checked: duration - 1, accepted: duration };
    if (loss === null) Object.assign(row, { reports: true, forecasts: true });
    else row.clean = -loss;
    assert.equal(withinTarget(service, row), true);
    for (const change of [
      { detected: -1 }, { frozen: 1 }, { checked: 3 }, { accepted: undefined },
      { accepted: duration - 2 }, { accepted: duration + 0.01 },
      ...(loss === null
        ? [{ reports: false }, { forecasts: undefined }]
        : [{ clean: -loss - 0.01 }, { clean: 1 }, { clean: null }]),
    ]) {
      assert.equal(withinTarget(service, { ...row, ...change }), false);
    }
  });
}

// Mail returns out of order. Fictional escalation intervals are not response promises.
function backlog(now, tickets) {
  return tickets.toSorted((a, b) => a.received - b.received).map(ticket => {
    const { request, received, acceptedBy } = ticket;
    const age = now - received;
    const escalate = age >= 20 ? 'release' : age >= 10 ? 'backup' : 'primary';
    return [request, acceptedBy ?? 'intake', acceptedBy ? null : escalate];
  });
}

test('outage preserves original receipt order and assignment until acknowledgement', () => {
  const tickets = [
    { request: 'lockout', received: 19 },
    { request: 'privacy', received: 0 },
    { request: 'duplicate', received: 10 },
  ];
  assert.deepEqual(backlog(20, tickets), [
    ['privacy', 'intake', 'release'],
    ['duplicate', 'intake', 'backup'],
    ['lockout', 'intake', 'primary'],
  ]);
  tickets[1].acceptedBy = 'privacy owner';
  tickets[2].acceptedBy = 'backup';
  assert.deepEqual(backlog(30, tickets), [
    ['privacy', 'privacy owner', null],
    ['duplicate', 'backup', null],
    ['lockout', 'intake', 'backup'],
  ]);
});
