import test from 'node:test';
import assert from 'node:assert/strict';
import { assignBetaAliases } from './beta-aliases.mjs';

const preview = { url: 'example.vercel.app', id: 'dpl_123', projectId: 'sample', target: null, readyState: 'READY' };
const aliases = ['pwusagebeta.fm.rodeo', 'beta.gridsquirrel.app'];

function run({ url = 'https://' + preview.url, deployment = preview, calls = [], fail, stale } = {}) {
  return assignBetaAliases(url, 'sample', async path => {
    calls.push(path);
    if (path === 'v13/deployments/' + preview.url) return deployment;
    const alias = path.split('/').pop();
    return { alias, deploymentId: alias === stale ? 'dpl_old' : preview.id };
  }, async alias => {
    calls.push(alias);
    if (alias === fail) throw new Error('assignment failed');
  });
}

test('assigns both hosts then independently verifies their deployment IDs', async () => {
  const calls = [];
  await run({ calls });
  assert.deepEqual(calls, ['v13/deployments/' + preview.url, ...aliases, ...aliases.map(a => 'v4/aliases/' + a)]);
});

test('invalid target cannot change aliases', async () => {
  for (const url of ['', 'https://example.vercel.app.other.test', 'https://example.vercel.app/path']) {
    await assert.rejects(run({ url }));
  }
  for (const change of [{ id: undefined }, { url: 'other.vercel.app' }, { projectId: 'other' },
    { target: 'production' }, { readyState: 'ERROR' }]) {
    const calls = [];
    await assert.rejects(run({ calls, deployment: { ...preview, ...change } }));
    assert.equal(calls.length, 1);
  }
});

for (const alias of aliases) {
  test('fails on assignment error or stale identity for ' + alias, async () => {
    await assert.rejects(run({ fail: alias }));
    await assert.rejects(run({ stale: alias }));
  });
}

test('missing records, wrong host and lookup failures fail closed', async () => {
  for (const record of [null, {}, { alias: 'other.test', deploymentId: preview.id }, undefined]) {
    await assert.rejects(assignBetaAliases('https://' + preview.url, 'sample', async path => {
      if (path.startsWith('v13/')) return preview;
      if (record === undefined) throw new Error('unavailable');
      return record;
    }, () => {}));
  }
});
