'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const servicePath = path.join(root, 'src/api/services/manager-optional-services.service.ts');
const source = fs.readFileSync(servicePath, 'utf8');
const compiled = ts.transpileModule(source, {
  fileName: servicePath,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture(overrides = {}) {
  const rows = new Map();
  const hosts = new Map(['traccar', 'kafka', 'nats', 'transcription'].map((id) => [id, true]));
  const calls = [];
  const used = new Map(Object.entries(overrides.usage || {}));
  const env = {
    TRACCAR_ENABLED: 'true',
    KAFKA_ENABLED: 'true',
    NATS_ENABLED: 'true',
    SQS_ENABLED: 'true',
    PUSHER_ENABLED: 'true',
    SPEECH_ENABLED: 'true',
    TRANSCRIPTION_ENABLED: 'true',
    ...(overrides.env || {}),
  };

  const prisma = {
    managerOptionalServiceSetting: {
      async findMany() { return [...rows.values()].map((row) => ({ ...row })); },
      async findUnique({ where }) { return rows.has(where.service) ? { ...rows.get(where.service) } : null; },
      async create({ data }) {
        if (rows.has(data.service)) throw new Error('Duplicate');
        rows.set(data.service, { ...data });
        return { ...data };
      },
      async updateMany({ where, data }) {
        const row = rows.get(where.service);
        if (!row || row.version !== where.version ||
            (where.pendingDisable !== undefined && row.pendingDisable !== where.pendingDisable)) {
          return { count: 0 };
        }
        rows.set(where.service, {
          ...row,
          ...data,
          version: data.version && typeof data.version === 'object' ?
            row.version + data.version.increment : data.version,
        });
        return { count: 1 };
      },
    },
    findHubTraccarBinding: { count: async () => used.get('traccar') || 0 },
    transcriptionJob: { count: async () => used.get('transcription') || 0 },
  };
  for (const name of ['kafka', 'nats', 'pusher', 'sqs']) {
    prisma[name] = { count: async () => used.get(name) || 0 };
  }
  const events = {};
  for (const id of ['kafka', 'nats', 'pusher', 'sqs']) {
    events[id] = {
      status: true,
      pendingDeliveryCount: 0,
      natsClient: null,
      async init() { this.status = true; },
      async disable() { this.status = false; },
      async cleanup() { this.status = false; },
    };
  }
  const speech = {
    async init() { calls.push('speech:initialize'); },
    async shutdown() { calls.push('speech:shutdown'); },
  };
  const control = {
    OPTIONAL_SERVICE_IDS: ['traccar', 'kafka', 'nats', 'transcription'],
    serviceControlClient: {
      async status(id) {
        calls.push('status:' + id);
        return { service: id, active: hosts.get(id), healthy: true, components: [] };
      },
      async transition(id, action) {
        calls.push(action + ':' + id);
        hosts.set(id, action === 'start');
        return { service: id, active: hosts.get(id), healthy: true, components: [] };
      },
    },
    ServiceControlUnavailable: class ServiceControlUnavailable extends Error {},
  };
  const sandbox = { module: { exports: {} }, exports: {}, process: { env }, console };
  sandbox.exports = sandbox.module.exports;
  sandbox.require = (name) => {
    if (name === './service-control-client') return control;
    throw new Error('Unexpected import: ' + name);
  };
  vm.runInNewContext(compiled, sandbox, { filename: servicePath });
  const serviceClass = sandbox.module.exports.ManagerOptionalServicesService;
  return {
    makeService: () => new serviceClass(prisma, events, speech),
    rows, hosts, used, calls, env, events, prisma,
  };
}

test('catalog exposes only six optional services and never offers database shutdown', async () => {
  const f = fixture();
  const items = await f.makeService().listing();
  const ids = items.map((item) => item.id);
  assert.deepEqual([...ids], ['traccar', 'pusher', 'sqs', 'kafka', 'nats', 'transcription']);
  assert.ok(!ids.includes('postgres'));
  assert.ok(!ids.includes('mysql'));
  assert.equal(items.find((x) => x.id === 'pusher').kind, 'integration');
  assert.equal(items.find((x) => x.id === 'sqs').kind, 'integration');
  assert.equal(items.find((x) => x.id === 'traccar').kind, 'container');
  await assert.rejects(f.makeService().save({ service: 'postgres', version: 1, enabled: false }), /desconhecido/);
  await assert.rejects(f.makeService().save({ service: 'mysql', version: 1, enabled: false }), /desconhecido/);
  assert.ok(!f.calls.some((x) => x.startsWith('stop:')));
});

test('Kafka linked to an instance cannot be stopped immediately', async () => {
  const f = fixture({ usage: { kafka: 3 } });
  const service = f.makeService();
  const current = (await service.listing()).find((item) => item.id === 'kafka');
  assert.equal(current.usageCount, 3);
  await assert.rejects(
    service.save({ service: 'kafka', enabled: false, version: current.version }),
    (error) => error.status === 409,
  );
  assert.equal(f.rows.size, 0);
  assert.equal(f.hosts.get('kafka'), true);
  assert.ok(!f.calls.includes('stop:kafka'));
});

test('Kafka pending disable defers reboot when linked, then stops only on a future safe boot', async () => {
  const f = fixture({ usage: { kafka: 2 } });
  const first = f.makeService();
  const scheduled = await first.save({ service: 'kafka', enabled: false, version: 1, deferUntilRestart: true });
  assert.equal(scheduled.pendingDisable, true);
  assert.equal(scheduled.enabled, true);
  assert.equal(f.hosts.get('kafka'), true);
  const second = f.makeService();
  await second.restore();
  assert.equal(f.events.kafka.status, true, 'configured consumers must not be disconnected at boot');
  await second.reconcile();
  assert.equal(f.hosts.get('kafka'), true);
  assert.equal(f.rows.get('kafka').pendingDisable, true);
  f.used.set('kafka', 0);
  const third = f.makeService();
  await third.restore();
  assert.equal(f.events.kafka.status, false);
  await third.reconcile();
  assert.equal(f.hosts.get('kafka'), false);
  assert.equal(f.rows.get('kafka').pendingDisable, false);
  assert.equal(f.rows.get('kafka').enabled, false);
});

test('Pending SQS shutdown can be cancelled before restart with optimistic versioning', async () => {
  const f = fixture({ usage: { sqs: 1 } });
  const service = f.makeService();
  const scheduled = await service.save({ service: 'sqs', enabled: false, version: 1, deferUntilRestart: true });
  await assert.rejects(
    service.save({ service: 'sqs', enabled: true, version: 1 }),
    (error) => error.status === 409,
  );
  const cancelled = await service.save({ service: 'sqs', enabled: true, version: scheduled.version });
  assert.equal(cancelled.pendingDisable, false);
  assert.equal(cancelled.enabled, true);
  assert.ok(!f.calls.some((name) => name.includes('sqs') && (name.includes('stop:') || name.includes('start:'))));
});

test('In-process Pusher and SQS disable without Docker when unused', async () => {
  const f = fixture();
  const service = f.makeService();
  for (const id of ['pusher', 'sqs']) {
    const result = await service.save({ service: id, enabled: false, version: 1 });
    assert.equal(result.enabled, false);
    assert.equal(result.pendingDisable, false);
    assert.equal(result.kind, 'integration');
    assert.equal(f.events[id].status, false);
  }
  assert.ok(!f.calls.some((item) => /^stop:(pusher|sqs)/.test(item)));
});

test('queued transcription jobs are never lost during a scheduled reboot', async () => {
  const f = fixture({ usage: { transcription: 2 } });
  await f.makeService().save({ service: 'transcription', enabled: false, version: 1, deferUntilRestart: true });
  const reboot = f.makeService();
  await reboot.restore();
  assert.equal(f.env.SPEECH_ENABLED, 'true');
  await reboot.reconcile();
  assert.equal(f.hosts.get('transcription'), true);
  assert.equal(f.rows.get('transcription').pendingDisable, true);
  assert.ok(!f.calls.includes('stop:transcription'));
});

test('normalization does not disable Kafka/NATS without an explicit saved decision', async () => {
  const f = fixture();
  const reboot = f.makeService();
  await reboot.restore();
  assert.equal(f.events.kafka.status, true);
  assert.equal(f.events.nats.status, true);
  await reboot.reconcile();
  assert.ok(!f.calls.includes('stop:kafka'));
  assert.ok(!f.calls.includes('stop:nats'));
});
