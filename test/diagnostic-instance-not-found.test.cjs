'use strict';

require('tsx/cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const express = require('express');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const privateName = 'SECRET-SCOUT-INSTANCE-557599998888';
const globalKey = 'GLOBAL-ADMIN-KEY';
const instanceKey = 'INSTANCE-KEY';
const { sanitizeDiagnostic, pseudonym } = require('../src/diagnostics/diagnostic-sanitizer.ts');
const { createDiagnosticObserver, isExpectedInstanceNotFound } = require('../src/diagnostics/diagnostic-http.ts');

function loadTs(relativePath, mocks) {
  const filename = path.join(root, relativePath);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded.require = id => Object.hasOwn(mocks, id) ? mocks[id] : Module.prototype.require.call(loaded, id);
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  loaded._compile(code, filename);
  return loaded.exports;
}

function exception(status) {
  return class extends Error {
    constructor(message = '') { super(message); this.status = status; }
  };
}

async function harness(t, windowMs = 30) {
  const records = [];
  const runtime = { waInstances: {} };
  const known = new Map([['active-one', { name: 'active-one', id: 'inst-1', token: instanceKey }]]);
  let reads = 0;
  const repository = { instance: {
    async findFirst({ where }) {
      reads++;
      return known.get(where.name) || null;
    },
    async findUnique({ where }) {
      reads++;
      return known.get(where.name) || null;
    },
  } };
  const environment = {
    configService: { get: category => {
      if (category === 'CACHE') return { REDIS: { ENABLED: false, SAVE_INSTANCES: false } };
      if (category === 'DATABASE') return { SAVE_DATA: { INSTANCE: true } };
      if (category === 'AUTHENTICATION') return { API_KEY: { KEY: globalKey } };
      throw Error('Unexpected configuration type: ' + category);
    } },
  };
  const exceptions = {
    BadRequestException: exception(400),
    ForbiddenException: exception(403),
    InternalServerErrorException: exception(500),
    NotFoundException: exception(404),
    UnauthorizedException: exception(401),
  };
  const mocks = {
    '@api/server.module': { prismaRepository: repository, waMonitor: runtime, cache: {} },
    '@config/env.config': environment,
    '@exceptions': exceptions,
    '@config/logger.config': { Logger: class { error() {} } },
  };
  const { authGuard } = loadTs('src/api/guards/auth.guard.ts', mocks);
  const { instanceExistsGuard } = loadTs('src/api/guards/instance.guard.ts', mocks);
  const app = express();
  app.use(createDiagnosticObserver({ record(input) {
    const event = sanitizeDiagnostic(input);
    if (event) records.push(event);
  } }, { missingWindowMs: windowMs }));

  // The production router uses the same middleware order, with the real
  // operational endpoint unchanged.
  const wrapped = fn => (req, res, next) => {
    try { Promise.resolve(fn(req, res, next)).catch(next); }
    catch (error) { next(error); }
  };
  const instanceRoutes = express.Router();
  instanceRoutes.get('/connectionState/:instanceName',
    wrapped(authGuard.apikey), wrapped(instanceExistsGuard),
    (req, res) => res.json({ instance: { instanceName: req.params.instanceName, state: 'close' } }));
  app.use('/instance', instanceRoutes);
  const messageRoutes = express.Router();
  messageRoutes.post('/sendText/:instanceName',
    wrapped(authGuard.apikey), wrapped(instanceExistsGuard),
    (_req, res) => res.status(201).json({ sent: true }));
  app.use('/message', messageRoutes);
  app.get('/other-resource', (_req, _res, next) => next(Object.assign(new Error('Missing'), { status: 404 })));
  app.get('/broken-resource', (_req, _res, next) => next(Object.assign(new Error('Broken'), { status: 503 })));
  let reportableErrors = 0;
  let webhookErrors = 0;
  app.use((error, _req, res, _next) => {
    const expected = isExpectedInstanceNotFound(error, res);
    if (!expected) { reportableErrors++; webhookErrors++; }
    const status = error.status || 500;
    res.status(status).json({
      status, error: status === 404 ? 'Not Found' : 'Error',
      ...(expected ? { code: 'INSTANCE_NOT_FOUND' } : {}),
    });
  });
  const listener = http.createServer(app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    listener.closeAllConnections(); listener.close(resolve);
  }));
  const port = listener.address().port;
  const request = async (route, apikey = globalKey, method = 'GET') => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: apikey ? { apikey } : {},
    });
    return { status: response.status, body: await response.json(), trace: response.headers.get('x-request-id') };
  };
  return { request, records, repository, known, runtime, stats: () => ({ reads, reportableErrors, webhookErrors }) };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('missing instance returns 404 and stable machine code without duplicated internal errors or webhooks', async t => {
  const h = await harness(t);
  const state = await h.request('/instance/connectionState/' + privateName);
  const send = await h.request('/message/sendText/' + privateName, globalKey, 'POST');
  assert.equal(state.status, 404);
  assert.equal(send.status, 404);
  assert.equal(state.body.code, 'INSTANCE_NOT_FOUND');
  assert.equal(send.body.code, 'INSTANCE_NOT_FOUND');
  assert.equal(h.stats().reportableErrors, 0);
  assert.equal(h.stats().webhookErrors, 0);
  const missing = h.records.filter(e => e.code === 'instance.not_found');
  assert.equal(missing.length, 2);
  assert.ok(missing.every(e => e.level === 'info' && e.details.status === 404));
  assert.deepEqual(missing.map(e => e.details.method), ['GET', 'POST']);
  assert.equal(missing[0].instanceId, 'instance-' + pseudonym(privateName));
  assert.equal(missing[0].details.route, '/instance/connectionState/:instanceName');
  const serialized = JSON.stringify(h.records);
  assert.ok(!serialized.includes(privateName));
  assert.ok(!serialized.includes('557599998888'));
});

test('authorization precedes existence checks; revoked instance tokens cannot enumerate deleted instances', async t => {
  const h = await harness(t);
  const missing = await h.request('/instance/connectionState/' + privateName, 'invalid-key');
  assert.equal(missing.status, 401);
  assert.equal(h.stats().reads, 1, 'auth may verify token but missing guard must never run');
  const anonymous = await h.request('/instance/connectionState/' + privateName, '');
  assert.equal(anonymous.status, 401);
  assert.equal(h.stats().reads, 1, 'no database lookup for anonymous caller');
  const valid = await h.request('/instance/connectionState/active-one', instanceKey);
  assert.equal(valid.status, 200);
  assert.equal(valid.body.instance.state, 'close');
  assert.equal(h.stats().reportableErrors, 2);
  assert.equal(h.records.filter(e => e.code === 'instance.not_found').length, 0);
});

test('repeated missing-instance probes are summarized without losing the first trace', async t => {
  const h = await harness(t, 150);
  const attempts = await Promise.all(Array.from({ length: 6 }, () =>
    h.request('/instance/connectionState/' + privateName)));
  assert.ok(attempts.every(x => x.status === 404 && x.body.code === 'INSTANCE_NOT_FOUND'));
  assert.equal(h.records.filter(e => e.code === 'instance.not_found').length, 1);
  await sleep(200);
  const own = h.records.filter(e => e.code === 'instance.not_found');
  assert.equal(own.length, 2);
  assert.deepEqual(own.map(e => e.details.attempts), [1, 5]);
  assert.deepEqual(own.map(e => e.details.grouped), [false, true]);
  assert.equal(own[0].traceId, attempts[0].trace);
  assert.equal(own[1].traceId, undefined);
});

test('unrelated 404 and actual 503 remain reportable with existing diagnostic semantics', async t => {
  const h = await harness(t);
  const a = await h.request('/other-resource');
  const b = await h.request('/broken-resource');
  assert.equal(a.status, 404);
  assert.equal(b.status, 503);
  assert.equal(a.body.code, undefined);
  assert.equal(b.body.code, undefined);
  assert.equal(h.stats().reportableErrors, 2);
  assert.equal(h.stats().webhookErrors, 2);
  assert.deepEqual(h.records.filter(e => e.code === 'http.request').map(e => e.level), ['warn', 'error']);
  assert.equal(h.records.some(e => e.code === 'instance.not_found'), false);
});

test('the installed production router authenticates before any existence lookup', () => {
  const code = fs.readFileSync(path.join(root, 'src/api/routes/index.router.ts'), 'utf8');
  assert.match(code, /const guards = \[authGuard\['apikey'\], instanceExistsGuard, instanceLoggedGuard, findHubChannelBoundary\]/);
  const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
  assert.match(main, /if \(!expectedMissingInstance\) \{\s*diagnostics\.record/);
  assert.match(main, /if \(\s*!expectedMissingInstance\s*&&\s*webhook\.EVENTS\.ERRORS_WEBHOOK/);
  assert.match(main, /code: 'INSTANCE_NOT_FOUND'/);
});
