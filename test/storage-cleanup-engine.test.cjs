'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(pathname, dependencies = {}) {
  const filename = path.join(root, pathname);
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  mod.require = key => Object.hasOwn(dependencies, key) ? dependencies[key] : require(key);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename);
  return mod.exports;
}

function fixture() {
  const rows = [
    { id: 'm1', fileName: 'a/one.png', type: 'imagemessage', mimetype: 'image/png', instanceId: 'i1',
      createdAt: new Date('2026-09-01'), Message: { id: 'msg1', key: {}, messageTimestamp: 1000 } },
    { id: 'm2', fileName: 'a/two.mp4', type: 'videomessage', mimetype: 'video/mp4', instanceId: 'i2',
      createdAt: new Date('2026-09-01'), Message: { id: 'msg2', key: {}, messageTimestamp: 1000 } },
  ];
  const objects = [
    { key: 'argws-connect-api/a/one.png', size: 100, lastModified: '2026-09-01T00:00:00Z' },
    { key: 'argws-connect-api/a/two.mp4', size: 500, lastModified: '2026-09-01T00:00:00Z' },
    { key: 'argws-connect-api/a/orphan.tmp', size: 30, lastModified: '2026-09-01T00:00:00Z' },
    { key: 'backups/keep.zip', size: 9000, lastModified: '2026-09-01T00:00:00Z' },
  ];
  const executions = [];
  const policy = { id: 1, version: 1, enabled: true, statusRetentionHours: 24, runEveryHours: 24,
    orphanCleanupEnabled: false, orphanRetentionHours: 24, rules: [], nextRunAt: null, lastRunAt: null, leaseUntil: null };
  const db = {
    media: {
      findMany: async () => [...rows],
      findUnique: async ({ where }) => rows.find(row => row.id === where.id) || null,
      count: async ({ where }) => rows.filter(row => row.fileName === where.fileName).length,
      deleteMany: async ({ where }) => {
        const idx = rows.findIndex(row => row.id === where.id && row.fileName === where.fileName);
        if (idx < 0) return { count: 0 };
        rows.splice(idx, 1);
        return { count: 1 };
      },
    },
    message: { findMany: async () => [], findUnique: async () => null, deleteMany: async () => ({ count: 0 }) },
    instance: { findMany: async () => [{ id: 'i1', name: 'alpha' }, { id: 'i2', name: 'beta' }] },
    storageCleanupExecution: {
      create: async ({ data }) => { executions.push(data); return data; },
      update: async ({ where, data }) => {
        const found = executions.find(row => row.id === where.id);
        Object.assign(found, data);
        return found;
      },
      findMany: async ({ where, skip = 0, take = 100 }) =>
        executions.filter(item => item.createdAt >= where.createdAt.gte && item.createdAt <= where.createdAt.lte)
          .sort((a, b) => b.createdAt - a.createdAt).slice(skip, skip + take),
      count: async ({ where }) =>
        executions.filter(item => item.createdAt >= where.createdAt.gte && item.createdAt <= where.createdAt.lte).length,
    },
    storageCleanupPolicy: {
      upsert: async () => policy,
      updateMany: async ({ where, data }) => {
        if (where.version !== undefined && where.version !== policy.version) return { count: 0 };
        Object.assign(policy, data);
        if (data.version?.increment) policy.version += data.version.increment;
        return { count: 1 };
      },
    },
  };
  const deletions = [];
  const deps = {
    '@api/integrations/storage/s3/libs/minio.server': {
      BUCKET: { BUCKET_NAME: 'owned' },
      deleteStoredFile: async file => {
        deletions.push(file);
        const idx = objects.findIndex(o => o.key === 'argws-connect-api/' + file);
        if (idx >= 0) objects.splice(idx, 1);
        return true;
      },
      listBucketObjects: async (prefix = '') => ({
        objects: objects.filter(o => o.key.startsWith(prefix)), truncated: false,
      }),
      MANAGED_OBJECT_PREFIX: 'argws-connect-api/',
      managedObjectKey: file => file && !file.includes('..') ? 'argws-connect-api/' + file : null,
      minioEnabled: () => true,
    },
    '@config/logger.config': { Logger: class { warn() {} error() {} info() {} } },
    '../../diagnostics/diagnostics.service': { diagnostics: { record() {} } },
    '@utils/prismaJsonPath': { prismaJsonPath: p => [p] },
  };
  const { ManagerStorageService } = load('src/api/services/manager-storage.service.ts', deps);
  return { service: new ManagerStorageService(db), rows, objects, deletions, executions, policy };
}

test('previews advanced cleaning without touching third-party prefixes', async () => {
  const f = fixture();
  const preview = await f.service.cleanupPreview({ scope: 'global', resource: 'all', olderThanDays: 0 });
  assert.equal(preview.count, 3);
  assert.equal(preview.bytes, 630);
  assert.ok(preview.candidates.every(row => row.objectKey.startsWith('argws-connect-api/')));
  await assert.rejects(f.service.cleanup({ planId: preview.planId, confirm: true }), /LIMPAR TUDO/);
  assert.equal(f.deletions.length, 0);
  const result = await f.service.cleanup({ planId: preview.planId, confirm: true, confirmation: 'LIMPAR TUDO' });
  assert.equal(result.removed, 3);
  assert.equal(result.freedBytes, 630);
  assert.equal(f.rows.length, 0);
  assert.deepEqual(f.objects.map(o => o.key), ['backups/keep.zip']);
  assert.equal(f.executions[0].status, 'completed');
});

test('scope selection never attributes an orphan to an instance', async () => {
  const f = fixture();
  const preview = await f.service.cleanupPreview({ scope: 'instance', instanceId: 'i1', resource: 'all', olderThanDays: 0 });
  assert.equal(preview.count, 1);
  await assert.rejects(
    f.service.cleanupPreview({ scope: 'instance', instanceId: 'i1', resource: 'untracked' }),
    /não podem ser atribuídos/,
  );
});

test('unknown age is protected by retention and concurrent policy edit fails', async () => {
  const f = fixture();
  f.rows[0].createdAt = null;
  const preview = await f.service.cleanupPreview({ scope: 'global', resource: 'all', olderThanDays: 30 });
  assert.ok(!preview.candidates.some(o => o.mediaId === 'm1'));
  await f.service.cleanupPolicy();
  const updated = await f.service.saveCleanupPolicy({
    version: 1, enabled: true, statusRetentionHours: 24, runEveryHours: 24,
    orphanCleanupEnabled: false, orphanRetentionHours: 24, rules: [],
  });
  assert.equal(updated.version, 2);
  await assert.rejects(f.service.saveCleanupPolicy({
    version: 1, enabled: true, statusRetentionHours: 24, runEveryHours: 24,
    orphanCleanupEnabled: false, orphanRetentionHours: 24, rules: [],
  }), /outra sessão/);
});


test('cleanup history returns bounded pages across a stable 24-hour window', async () => {
  const f = fixture();
  const now = Date.now();
  for (let i = 0; i < 220; i++) {
    f.executions.push({ id: 'log-' + String(i).padStart(3,'0'),
      createdAt: new Date(now - i * 60000), resource: 'all', freedBytes: BigInt(1024),
      requested: 100, removed: 100, scope: 'global', status: 'completed' });
  }
  f.executions.push({ id: 'old-log', createdAt: new Date(now - 2 * 86400000), freedBytes: 100n });
  const first = await f.service.cleanupHistory({ limit: 100 });
  assert.equal(first.items.length, 100);
  assert.equal(first.total, 220);
  assert.equal(first.totalPages, 3);
  assert.equal(first.items[0].id, 'log-000');
  assert.equal(first.items[0].freedBytes, 1024);
  const second = await f.service.cleanupHistory({ page: 2, limit: 100, until: first.until });
  assert.equal(second.items.length, 100);
  assert.equal(second.items[0].id, 'log-100');
  const third = await f.service.cleanupHistory({ page: 3, limit: 100, until: first.until });
  assert.equal(third.items.length, 20);
  assert.equal(third.items.some(item => item.id === 'old-log'), false);
  await assert.rejects(f.service.cleanupHistory({ page: 1, limit: 1000 }), /Paginação/);
  await assert.rejects(f.service.cleanupHistory({ limit: 100, until: 'invalid' }), /Janela/);
});
