'use strict';
require('tsx/cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { test } = require('node:test');
const { DiagnosticStore } = require('../src/diagnostics/diagnostic-store.ts');

const NOW = Date.parse('2026-10-11T12:00:00.000Z');
const event = (id, days) => ({
  id: 'evt-' + id,
  timestamp: new Date(NOW - days * 86400000).toISOString(),
  level: 'info', category: 'runtime', code: 'runtime.sample', summary: 'Amostra de execução.', details: {},
});
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'connect-diagnostic-purge-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = new DiagnosticStore(dir, { clock: () => NOW });
  await store.init();
  await store.updateSettings({ retentionDays: 30, maxDiskMB: 64 });
  return { store, dir };
}
const list = async store => (await store.query()).events;

test('manual purge previews and rewrites a mixed segment without removing recent events or settings', async t => {
  const { store, dir } = await fixture(t);
  store.append(event('old', 6));
  store.append(event('recent', 1));
  await store.flush();
  const initial = await store.previewCleanup('older-than', 3);
  assert.equal(initial.eligibleEvents, 1);
  assert.equal((await list(store)).length, 2);
  await assert.rejects(store.executeCleanup({ planId: initial.planId, confirmation: 'YES' }), /Confirmação/);
  const result = await store.executeCleanup({ planId: initial.planId, confirmation: 'LIMPAR LOGS' });
  assert.equal(result.removedEvents, 1);
  assert.equal(result.skippedSegments, 0);
  assert.deepEqual((await list(store)).map(e => e.id), ['evt-recent']);
  const restarted = new DiagnosticStore(dir, { clock: () => NOW });
  assert.deepEqual((await list(restarted)).map(e => e.id), ['evt-recent']);
  const state = await restarted.snapshot();
  assert.equal(state.retentionDays, 30);
  assert.equal(state.maxDiskBytes, 64 * 1024 * 1024);
});

test('all purge never removes settings, requires preview and expires plans', async t => {
  const { store, dir } = await fixture(t);
  store.append(event('one', 1));
  await store.flush();
  const p = await store.previewCleanup('all', 0);
  const res = await store.executeCleanup({ planId: p.planId, confirmation: 'LIMPAR LOGS' });
  assert.equal(res.removedEvents, 1);
  assert.deepEqual(await list(store), []);
  assert.ok((await fs.readdir(dir)).includes('settings.json'));
  await assert.rejects(store.executeCleanup({ planId: p.planId, confirmation: 'LIMPAR LOGS' }), /Prévia expirada/);
  await assert.rejects(store.previewCleanup('older-than', 31), /Seleção/);
});

test('live export keeps immutable reader pinned until it finishes', async t => {
  const { store } = await fixture(t);
  store.append(event('one', 2));
  await store.flush();
  const reader = store.exportRecords();
  assert.equal((await reader.next()).value.id, 'evt-one');
  const plan = await store.previewCleanup('all', 0);
  const skipped = await store.executeCleanup({ planId: plan.planId, confirmation: 'LIMPAR LOGS' });
  assert.equal(skipped.partial, true);
  assert.equal(skipped.skippedSegments, 1);
  await reader.return();
  const next = await store.previewCleanup('all', 0);
  assert.equal((await store.executeCleanup({ planId: next.planId, confirmation: 'LIMPAR LOGS' })).removedEvents, 1);
});
