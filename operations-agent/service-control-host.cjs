'use strict';

/**
 * Optional, host-installed Docker Compose controller. The API never receives
 * docker.sock or a Docker command interface. Only fixed groups can be toggled.
 * Access is through a single Unix-domain socket with filesystem permissions.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const runFile = promisify(execFile);

const GROUPS = Object.freeze({
  kafka: { profile: 'kafka', services: ['volume-init', 'zookeeper', 'kafka'] },
  traccar: { profile: 'traccar', services: ['traccar-postgres', 'traccar', 'traccar-bootstrap'] },
  nats: { profile: 'nats', services: ['nats'] },
  transcription: { profile: 'transcription', services: ['transcription-service'] },
  mysql: { profile: 'mysql', services: ['mysql-volume-init', 'mysql'] },
});

function validateProject(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,79}$/.test(value)) throw new Error('Invalid project');
  return value;
}
function groupServices(project, group, composeServices = null) {
  validateProject(project);
  const definition = GROUPS[group];
  if (!definition) throw new Error('Unknown optional service');
  return {
    profile: definition.profile,
    names: definition.services.map((name) => {
      if (!composeServices) return name + '-' + project;
      const candidates = [name, name + '-' + project].filter((candidate) =>
        Object.hasOwn(composeServices, candidate));
      if (candidates.length !== 1) throw new Error('Optional service missing or ambiguous');
      return candidates[0];
    }),
  };
}
function optionsFromEnvironment(env = process.env) {
  const project = validateProject(env.SERVICE_CONTROL_PROJECT || '');
  const directory = env.SERVICE_CONTROL_COMPOSE_DIR || '';
  const socket = env.SERVICE_CONTROL_SOCKET || '';
  if (!path.isAbsolute(directory) || !path.isAbsolute(socket)) throw new Error('Absolute service-control paths required');
  const realDirectory = fs.realpathSync(directory);
  if (realDirectory === '/' || !fs.statSync(realDirectory).isDirectory()) throw new Error('Invalid Compose directory');
  for (const file of ['compose.yaml', '.env']) {
    const name = path.join(realDirectory, file);
    if (!fs.statSync(name).isFile()) throw new Error('Missing Compose file: ' + file);
    if (fs.realpathSync(name) !== name) throw new Error('Symlinked Compose configuration rejected');
  }
  if (path.dirname(socket) === '/' || !fs.statSync(path.dirname(socket)).isDirectory()) throw new Error('Invalid socket directory');
  if (fs.lstatSync(path.dirname(socket)).isSymbolicLink()) throw new Error('Symlinked socket directory rejected');
  return { project, directory: realDirectory, socket };
}
function composeArgs(project, profile, ...args) {
  return ['compose', '--project-name', project, '--env-file', '.env', '-f', 'compose.yaml',
    '--profile', profile, ...args];
}
function createExecutor(config, transport = runFile) {
  return async function execute(args, timeout = 240000, overrides = {}) {
    const env = { ...process.env, COMPOSE_PROFILES: '', ...overrides };
    const result = await transport('docker', args, {
      cwd: config.directory, timeout, maxBuffer: 1024 * 1024, windowsHide: true, env,
    });
    return String(result.stdout || '').trim();
  };
}
async function inspectServices(group, config, execute) {
  const inventory = JSON.parse(await execute(composeArgs(config.project, GROUPS[group].profile, 'config', '--format', 'json'), 30000));
  if (inventory.name !== config.project) throw new Error('Compose project identity mismatch');
  const { profile, names } = groupServices(config.project, group, inventory.services);
  const services = [];
  for (const name of names) {
    const ids = await execute(composeArgs(config.project, profile, 'ps', '-a', '-q', name), 15000);
    if (!ids) { services.push({ name, state: 'absent', health: null }); continue; }
    const id = ids.split(/\s+/)[0];
    const detail = JSON.parse(await execute(['inspect', '--format', '{{json .State}}', id], 15000));
    services.push({
      name,
      state: detail.Running ? 'running' : String(detail.Status || 'stopped'),
      health: detail.Health && typeof detail.Health.Status === 'string' ? detail.Health.Status : null,
    });
  }
  const active = services.some((service) => service.state === 'running');
  const healthy = services.every((service) => service.state === 'running' &&
    (!service.health || service.health === 'healthy'));
  return { service: group, active, healthy, components: services };
}
function makeHandler(config, execute) {
  let busy = false;
  async function transition(group, action) {
    if (busy) return { status: 409, payload: { error: 'Another service operation is in progress' } };
    busy = true;
    try {
      const { profile } = groupServices(config.project, group);
      // Preflight the configured project and services before running any Docker mutation.
      const rendered = JSON.parse(await execute(
        composeArgs(config.project, profile, 'config', '--format', 'json'), 30000,
      ));
      if (rendered.name !== config.project) throw new Error('Compose project identity mismatch');
      const { names } = groupServices(config.project, group, rendered.services);
      const order = action === 'start' ? names : [...names].reverse();
      for (const name of order) {
        if (action === 'start') {
          // Pull missing images only, one service at a time. Existing containers
          // and unrelated Compose projects are never recreated or removed.
          await execute(composeArgs(config.project, profile, 'up', '-d',
            '--no-deps', '--pull', 'missing', name), 240000,
            group === 'transcription' ? { SPEECH_ENABLED: 'true', TRANSCRIPTION_ENABLED: 'true' } : {});
          const deadline = Date.now() + 180000;
          let ready = false;
          while (Date.now() < deadline) {
            const ids = await execute(composeArgs(config.project, profile, 'ps', '-a', '-q', name), 15000);
            if (ids) {
              const current = JSON.parse(await execute(['inspect', '--format', '{{json .State}}', ids.split(/\s+/)[0]], 15000));
              if (current.Running && (!current.Health || current.Health.Status === 'healthy')) {
                ready = true; break;
              }
              if (current.Health?.Status === 'unhealthy' || current.Status === 'exited') break;
            }
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
          if (!ready) throw new Error('Service did not become ready: ' + name);
        } else {
          await execute(composeArgs(config.project, profile, 'stop', '-t', '120', name), 150000);
        }
      }
      const actual = await inspectServices(group, config, execute);
      return { status: action === 'start' && !actual.active ? 503 : 200, payload: actual };
    } catch {
      return { status: 503, payload: { error: 'Service operation failed; check host agent logs' } };
    } finally {
      busy = false;
    }
  }
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/health' && req.method === 'GET') return send(200, { status: 'ok' });
    const match = /^\/v1\/services\/(kafka|traccar|nats|transcription|mysql)(?:\/(start|stop))?$/.exec(req.url || '');
    if (!match) return send(404, { error: 'Unknown resource' });
    if (req.method === 'GET' && !match[2]) {
      try { return send(200, await inspectServices(match[1], config, execute)); }
      catch { return send(503, { error: 'Docker status unavailable' }); }
    }
    if (req.method !== 'POST' || !match[2]) return send(405, { error: 'Method not allowed' });
    // No bodies, compose arguments, image tags, container IDs, paths, or project names
    // from the caller are accepted; prevent an accidental request stream.
    if (Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'])
      return send(400, { error: 'Request body forbidden' });
    const result = await transition(match[1], match[2]);
    return send(result.status, result.payload);
  };
}
async function startHostAgent(env = process.env) {
  const config = optionsFromEnvironment(env);
  const execute = createExecutor(config);
  const socket = config.socket;
  if (fs.existsSync(socket)) {
    if (!fs.lstatSync(socket).isSocket()) throw new Error('Refusing to replace non-socket path');
    fs.unlinkSync(socket);
  }
  const server = http.createServer(makeHandler(config, execute));
  server.requestTimeout = 5000;
  server.headersTimeout = 6000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  fs.chmodSync(socket, 0o600);
  const stop = () => server.close(() => {
    if (fs.existsSync(socket) && fs.lstatSync(socket).isSocket()) fs.unlinkSync(socket);
  });
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  return server;
}
if (require.main === module) {
  startHostAgent().catch((error) => {
    console.error('Service-control agent failed:', error.message);
    process.exitCode = 1;
  });
}
module.exports = { GROUPS, groupServices, validateProject, composeArgs, makeHandler, startHostAgent };
