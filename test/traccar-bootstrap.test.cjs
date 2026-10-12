'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../scripts/traccar-bootstrap.cjs'), 'utf8');
const email = 'control@example.invalid';
const password = 'p'.repeat(40);

function response(status, value, headers = []) {
  return {
    status, ok: status >= 200 && status < 300,
    headers: { getSetCookie: () => headers, get: () => null },
    json: async () => value,
  };
}
async function scenario(resolve, customEnv = {}) {
  const log = [];
  const errors = [];
  const requests = [];
  const process = { env: {
    TRACCAR_INTERNAL_URL: 'http://traccar:8082',
    TRACCAR_ADMIN_EMAIL: email,
    TRACCAR_ADMIN_PASSWORD: password,
    ...customEnv,
  }};
  const context = {
    process, console: { log: (x) => log.push(x), error: (x, y) => errors.push(String(x) + String(y || '')) },
    URLSearchParams,
    AbortSignal: { timeout: () => new AbortController().signal },
    setTimeout: (fn) => { fn(); return 0; },
    fetch: async (url, options) => {
      const name = options.method + ' ' + new URL(url).pathname;
      requests.push({ name, body: options.body, headers: options.headers });
      return resolve(name, requests, options);
    },
  };
  await vm.runInNewContext(source.replace(/^#![^\n]*\n/, ''), context);
  return { requests, log, errors, process };
}

test('existing Traccar admin is authenticated before checking server; never creates an account', async () => {
  const result = await scenario((name) => {
    if (name === 'POST /api/session') return response(200, { id: 1 }, ['JSESSIONID=session01; Path=/']);
    if (name === 'GET /api/server') return response(200, { newServer: false, registration: false });
    throw Error('Unexpected request: ' + name);
  });
  assert.deepEqual(result.requests.map((x) => x.name), ['POST /api/session', 'GET /api/server']);
  assert.equal(result.requests[1].headers.Cookie, 'JSESSIONID=session01');
  assert.ok(result.log.some((x) => x.startsWith('Traccar interno validado.')));
  assert.equal(result.process.exitCode, undefined);
});

test('fresh Traccar creates an initial administrator only when newServer is confirmed', async () => {
  let registered = false;
  const result = await scenario((name) => {
    if (name === 'POST /api/session') return registered
      ? response(200, { id: 1 }, ['JSESSIONID=sessionNew; Path=/'])
      : response(401, {});
    if (name === 'GET /api/server') return response(200, {
      newServer: !registered,
      registration: registered,
    });
    if (name === 'POST /api/users') {
      registered = true;
      return response(200, { id: 1 });
    }
    if (name === 'PUT /api/server') return response(200, { registration: false });
    throw Error('Unexpected request: ' + name);
  });
  assert.deepEqual(result.requests.map((x) => x.name),
    ['POST /api/session', 'GET /api/server', 'POST /api/users',
      'POST /api/session', 'GET /api/server', 'PUT /api/server']);
  assert.equal(result.process.exitCode, undefined);
  assert.ok(result.requests.find((x) => x.name === 'POST /api/users'));
});

test('invalid existing credentials do not create a second user or reset the database', async () => {
  const result = await scenario((name) => {
    if (name === 'POST /api/session' || name === 'GET /api/server') return response(401, {});
    throw Error('Must not send ' + name);
  });
  assert.equal(result.process.exitCode, 1);
  assert.equal(result.requests.some((x) => x.name === 'POST /api/users'), false);
  assert.ok(result.errors.some((message) => message.includes('preserve users and data')));
});

test('missing administrator secret fails closed without connecting', async () => {
  const result = await scenario((name) => { throw Error('Unexpected network request: ' + name); },
    { TRACCAR_ADMIN_PASSWORD: 'short' });
  assert.equal(result.process.exitCode, 1);
  assert.equal(result.requests.length, 0);
  assert.ok(result.errors.some((x) => x.includes('independent administrator credentials')));
});
