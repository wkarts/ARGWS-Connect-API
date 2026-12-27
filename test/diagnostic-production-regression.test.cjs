'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');

function load(file, dependencies = {}) {
  const filename = path.join(root, file);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded.require = key => Object.hasOwn(dependencies, key) ? dependencies[key] : require(key);
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename);
  return loaded.exports;
}
function pusherFixture() {
  const errors = [], deliveries = [], lookups = [];
  const config = {
    ENABLED: true,
    GLOBAL: { ENABLED: false, APP_ID: 'global', KEY: 'key', SECRET: 'secret', CLUSTER: 'eu' },
    EVENTS: { MESSAGES_UPSERT: false },
  };
  class EventController {
    constructor(_repo, _monitor, enabled, name) { this.status = enabled; this.name = name; }
    async get(instance) { lookups.push(instance); return this.local || null; }
  }
  class Logger { error(error) { errors.push(error); } info() {} log() {} warn() {} }
  const { PusherController } = load('src/api/integrations/event/pusher/pusher.controller.ts', {
    '@config/env.config': { configService: { get: key => key === 'PUSHER' ? config : { LEVEL: [] } } },
    '@config/logger.config': { Logger }, '../event.controller': { EventController },
    pusher: { default: class {} },
  });
  const controller = new PusherController({}, {});
  const emit = (event, data, local = false) => controller.emit({
    event, data, local, instanceName: 'fixture', origin: 'unit', serverUrl: 'https://example.invalid',
    dateTime: '2026-10-10T00:00:00Z', sender: 'fixture',
  });
  return { controller, deliveries, errors, lookups, emit };
}

test('Pusher skips payload limit and serialization when there is no eligible target', async () => {
  const fixture = pusherFixture();
  await fixture.emit('messages.upsert', { large: 'a'.repeat(60_000) });
  assert.equal(fixture.errors.length, 0);
  assert.equal(fixture.lookups.length, 0);
  fixture.controller.local = { enabled: true, events: ['CONTACTS_UPDATE'], appId: 'local' };
  await fixture.emit('messages.upsert', { large: 'a'.repeat(60_000) }, true);
  assert.equal(fixture.errors.length, 0);
});

test('Pusher correctly rejects a genuinely oversize subscribed event without leaking its payload', async () => {
  const fixture = pusherFixture();
  fixture.controller.local = { enabled: true, events: ['MESSAGES_UPSERT'], appId: 'local' };
  fixture.controller.pusherClients.fixture = { trigger() { throw Error('must not dispatch oversize'); } };
  await fixture.emit('messages.upsert', { privateBody: 'a'.repeat(60_000) }, true);
  assert.equal(fixture.errors.length, 1);
  assert.equal(fixture.errors[0].code, 'ERR_OUT_OF_RANGE');
  assert.equal(JSON.stringify(fixture.errors).includes('privateBody'), false);
});

test('Pusher QR handling does not modify data shared with other integrations', async () => {
  const fixture = pusherFixture();
  fixture.controller.local = { enabled: true, events: ['QRCODE_UPDATED'], appId: 'local' };
  const seen = [];
  fixture.controller.pusherClients.fixture = { trigger: (...args) => { seen.push(args); return Promise.resolve(); } };
  const data = { qrcode: { base64: 'PRIVATE_QR', count: 5 } };
  await fixture.emit('qrcode.updated', data, true);
  assert.equal(data.qrcode.base64, 'PRIVATE_QR');
  assert.equal(seen.length, 1);
  assert.equal(seen[0][2].data.qrcode.base64, undefined);
  assert.equal(seen[0][2].data.qrcode.count, 5);
});

test('Pusher captures asynchronous target rejection without propagating to the provider', async () => {
  const fixture = pusherFixture();
  fixture.controller.local = { enabled: true, events: ['MESSAGES_UPSERT'], appId: 'local' };
  const expected = new Error('fixture failure');
  fixture.controller.pusherClients.fixture = { trigger: () => Promise.reject(expected) };
  await fixture.emit('messages.upsert', { text: 'hello' }, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(fixture.errors, [expected]);
});

test('Redis preserves one client after a rejected connect and subsequent error', async () => {
  const logged = [];
  const client = new EventEmitter();
  let creations = 0, connects = 0;
  client.isOpen = false;
  client.connect = () => { connects++; return Promise.reject(Object.assign(new Error('down'), { code: 'ECONNREFUSED' })); };
  class Logger { error(error) { logged.push(error); } verbose() {} }
  const { redisClient } = load('src/cache/rediscache.client.ts', {
    '@config/env.config': { configService: { get: () => ({ REDIS: { URI: 'redis://localhost:6379' } }) } },
    '@config/logger.config': { Logger },
    redis: { createClient: () => { creations++; return client; } },
  });
  const first = redisClient.getConnection();
  assert.equal(first, redisClient.getConnection());
  await new Promise(resolve => setImmediate(resolve));
  client.emit('error', Object.assign(new Error('reset'), { code: 'ECONNRESET' }));
  assert.equal(redisClient.getConnection(), first);
  assert.equal(creations, 1);
  assert.equal(connects, 1);
  assert.ok(logged.some(error => error.code === 'ECONNREFUSED'));
  assert.ok(logged.some(error => error.code === 'ECONNRESET'));
});

test('known adapters are readable in diagnostics but caller-controlled context remains pseudonymized', () => {
  const { sanitizeDiagnostic } = load('src/diagnostics/diagnostic-sanitizer.ts');
  for (const component of ['PusherController', 'WebhookController', 'RabbitmqController',
    'KafkaController', 'Redis', 'ChannelStartupService']) {
    const result = sanitizeDiagnostic({ code: 'runtime.error', component,
      error: Object.assign(new Error('SECRET_VALUE'), { code: 'ECONNRESET' }) });
    assert.equal(result.component, component);
    assert.equal(result.details.code, 'ECONNRESET');
    assert.ok(!JSON.stringify(result).includes('SECRET_VALUE'));
  }
  const arbitrary = sanitizeDiagnostic({ code: 'runtime.error', component: 'SECRET_VALUE' });
  assert.match(arbitrary.component, /^component-[a-f0-9]{12}$/);
  assert.ok(!JSON.stringify(arbitrary).includes('SECRET_VALUE'));
});

test('error-report HTTP failure is caught, with bounded timeout, and broker initialization rejects safely', () => {
  const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
  const eventManager = fs.readFileSync(path.join(root, 'src/api/integrations/event/event.manager.ts'), 'utf8');
  assert.match(main, /httpService\.post\('', errorData, \{ timeout: 10_000 \}\)\.catch\(/);
  for (const service of ['rabbitmq','pusher']) {
    assert.ok(eventManager.includes('void this.' + service + '.init().catch'));
  }
  assert.doesNotMatch(eventManager,/this\.(?:nats|kafka)\./);
});
