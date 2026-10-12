'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { GROUPS, groupServices, validateProject, composeArgs, makeHandler } = require('../operations-agent/service-control-host.cjs');

test('controller exposes only fixed service families within one Compose project', () => {
  assert.deepEqual(Object.keys(GROUPS), ['kafka', 'traccar', 'nats', 'transcription']);
  assert.deepEqual(groupServices('argws-connect-develop', 'kafka'), {
    profile: 'kafka',
    names: [
      'volume-init-argws-connect-develop',
      'zookeeper-argws-connect-develop',
      'kafka-argws-connect-develop',
    ],
  });
  assert.equal(groupServices('argws-connect-production', 'transcription').names[0],
    'transcription-service-argws-connect-production');
  for (const value of ['', '../other', 'foo bar', 'a;rm -rf /', 'x']) {
    assert.throws(() => validateProject(value));
  }
  assert.throws(() => groupServices('argws-connect-develop', 'api'));
  assert.throws(() => groupServices('argws-connect-develop', 'mysql'));
  assert.throws(() => groupServices('argws-connect-develop', 'postgres'));
  assert.throws(() => groupServices('argws-connect-develop', 'pusher'));
  assert.throws(() => groupServices('argws-connect-develop', 'sqs'));
  assert.throws(() => groupServices('argws-connect-develop', '../../etc'));
});

test('Traccar uses primary PostgreSQL in shared mode and retains old database for legacy', () => {
  const shared = groupServices('argws-connect-production', 'traccar', null, 'shared');
  const legacy = groupServices('argws-connect-production', 'traccar', null, 'dedicated');
  assert.deepEqual(shared.names, [
    'traccar-db-prepare-argws-connect-production',
    'traccar-argws-connect-production',
    'traccar-bootstrap-argws-connect-production',
  ]);
  assert.deepEqual(legacy.names, [
    'traccar-postgres-argws-connect-production',
    ...shared.names,
  ]);
  assert.ok(!shared.names.some(name => name.startsWith('traccar-postgres')));
  assert.ok(!shared.names.some(name => name.startsWith('postgres-argws-connect')));
});

test('Docker Compose arguments are array-only and tied to exact project', () => {
  const command = composeArgs('argws-connect-production', 'traccar', 'stop', '-t', '120', 'traccar-argws-connect-production');
  assert.deepEqual(command.slice(0, 9), [
    'compose', '--project-name', 'argws-connect-production',
    '--env-file', '.env', '-f', 'compose.yaml', '--profile', 'traccar',
  ]);
  assert.equal(command.at(-1), 'traccar-argws-connect-production');
});

test('host controller refuses unsupported resources, bodies and mutations of another project', async () => {
  const commands = [];
  const config = { project: 'argws-connect-production', directory: '/root/fake', token: 'a'.repeat(64) };
  const execute = async (args) => {
    commands.push(args);
    if (args.includes('config')) return JSON.stringify({
      name: 'another-project', services: { 'nats-argws-connect-production': {} },
    });
    return '';
  };
  const server = http.createServer(makeHandler(config, execute));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  async function request(resource, method = 'GET', body = undefined) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port, method, path: resource,
        headers: { 'X-Control-Token': config.token, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) },
      }, (res) => {
        let text = '';
        res.on('data', (data) => { text += data; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  try {
    // Internal endpoint requires a long independent secret even on the
    // private Docker network. A stolen Manager token alone is insufficient.
    const unauthorized = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port, method: 'POST', path: '/v1/services/nats/stop',
        headers: { 'X-Control-Token': 'wrong-token' },
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(unauthorized, 401);

    assert.equal((await request('/v1/services/../api/start', 'POST')).status, 404);
    assert.equal((await request('/v1/services/mysql/start', 'POST')).status, 404);
    assert.equal((await request('/v1/services/mysql/stop', 'POST')).status, 404);
    assert.equal((await request('/v1/services/postgres/stop', 'POST')).status, 404);
    assert.equal((await request('/v1/services/nats/start', 'POST', '{}')).status, 400);
    assert.equal((await request('/v1/services/nats/start', 'POST')).status, 503);
    assert.equal(commands.filter((args) => args.includes('up')).length, 0);
    assert.equal(commands.filter((args) => args.includes('stop')).length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('internal controller token is mandatory and timing-safe', () => {
  const { authorized } = require('../operations-agent/service-control-host.cjs');
  const token = 'x'.repeat(64);
  assert.equal(authorized(token, token), true);
  assert.equal(authorized('x'.repeat(63), token), false);
  assert.equal(authorized('y'.repeat(64), token), false);
  assert.equal(authorized(undefined, token), false);
  assert.equal(authorized(token, ''), false);
});

test('the controller never allows non-allowlisted API and databases', () => {
  const { groupServices } = require('../operations-agent/service-control-host.cjs');
  for (const value of ['postgres', 'mysql', 'api', 'service-control', 'sqs', 'pusher']) {
    assert.throws(() => groupServices('argws-connect-production', value));
  }
});

test('container bootstrap validates exact host path, project and secret before Docker access', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { optionsFromEnvironment } = require('../operations-agent/service-control-host.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-control-config-'));
  try {
    fs.writeFileSync(path.join(root, 'compose.yaml'), 'name: project\nservices: {}\n');
    fs.writeFileSync(path.join(root, '.env'), 'COMPOSE_PROJECT_NAME=argws-connect-production\n');
    const options = {
      SERVICE_CONTROL_PROJECT: 'argws-connect-production',
      SERVICE_CONTROL_COMPOSE_DIR: root,
      SERVICE_CONTROL_STACK_HOST_PATH: root,
      SERVICE_CONTROL_COMPOSE_FILE: 'compose.yaml',
      SERVICE_CONTROL_TOKEN: 'a'.repeat(64),
    };
    assert.equal(optionsFromEnvironment(options).directory, root);
    assert.throws(() => optionsFromEnvironment({ ...options, SERVICE_CONTROL_STACK_HOST_PATH: '/other/path' }));
    assert.throws(() => optionsFromEnvironment({ ...options, SERVICE_CONTROL_TOKEN: '' }));
    assert.throws(() => optionsFromEnvironment({ ...options, SERVICE_CONTROL_PROJECT: '../../host' }));
    assert.throws(() => optionsFromEnvironment({ ...options, SERVICE_CONTROL_COMPOSE_FILE: '../../compose.yaml' }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
