'use strict';

/**
 * Internal Compose sidecar. No host agent or Linux package is installed.
 * Only this container has access to docker.sock (a host-root-equivalent
 * capability). The primary API never receives that socket. All mutations are
 * strictly restricted to named services in one fixed Compose project.
 */
const http = require('node:http');
const { timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const runFile = promisify(execFile);

const GROUPS = Object.freeze({
  kafka: { profile: 'kafka', services: ['volume-init', 'zookeeper', 'kafka'] },
  traccar: { profile: 'traccar', services: ['traccar-db-prepare', 'traccar', 'traccar-bootstrap'] },
  nats: { profile: 'nats', services: ['nats'] },
  transcription: { profile: 'transcription', services: ['transcription-service'] },
});

function validateProject(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{2,79}$/.test(value)) throw new Error('Invalid project');
  return value;
}
function groupServices(project, group, composeServices = null, traccarMode = 'dedicated') {
  validateProject(project);
  const definition = GROUPS[group];
  if (!definition) throw new Error('Unknown optional service');
  const services = group === 'traccar' && traccarMode !== 'shared'
    ? ['traccar-postgres', ...definition.services] : definition.services;
  return {
    profile: definition.profile,
    names: services.map((name) => {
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
  const hostPath = env.SERVICE_CONTROL_STACK_HOST_PATH || '';
  const composeFile = env.SERVICE_CONTROL_COMPOSE_FILE || 'compose.yaml';
  const token = env.SERVICE_CONTROL_TOKEN || '';
  const port = Number(env.SERVICE_CONTROL_PORT || '8787');
  if (!/^(?:compose\.yaml|docker-compose\.yaml|docker-compose\.dev\.yaml|docker-compose\.yml)$/.test(composeFile))
    throw new Error('Compose filename not allowlisted');
  if (!path.isAbsolute(directory) || !path.isAbsolute(hostPath) || hostPath === '/')
    throw new Error('An absolute host stack path is required in .env');
  const realDirectory = fs.realpathSync(directory);
  if (!fs.statSync(realDirectory).isDirectory() || realDirectory !== hostPath)
    throw new Error('Controller must mount the stack at the exact host path');
  for (const file of [composeFile, '.env']) {
    const name = path.join(realDirectory, file);
    if (!fs.statSync(name).isFile() || fs.realpathSync(name) !== name)
      throw new Error('Missing or symlinked Compose configuration: ' + file);
  }
  const installedEnv = fs.readFileSync(path.join(realDirectory, '.env'), 'utf8');
  const projectMatches = [...installedEnv.matchAll(/^COMPOSE_PROJECT_NAME=(.*)$/gm)];
  if (projectMatches.length > 1) throw new Error('Ambiguous Compose project identity');
  if (projectMatches.length === 1) {
    const declared = projectMatches[0][1].trim().replace(/^["']|["']$/g, '');
    if (declared && declared !== project) throw new Error('Compose project differs from installed .env');
  }
    if (typeof token !== 'string' || token.length < 32 || token.length > 256 || /CHANGE_ME/i.test(token))
    throw new Error('Service control token requires an independent high-entropy secret');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid service-control port');
  const traccarMode = env.SERVICE_CONTROL_TRACCAR_DATABASE_MODE || 'dedicated';
  if (!['dedicated', 'shared'].includes(traccarMode)) throw new Error('Invalid Traccar database mode');
  return { project, directory: realDirectory, composeFile, token, port, traccarMode };
}
function authorized(received, expected) {
  if (typeof received !== 'string' || typeof expected !== 'string' || expected.length < 32)
    return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
function composeArgs(project, profile, ...args) {
  return ['compose', '--project-name', project, '--env-file', '.env', '-f', process.env.SERVICE_CONTROL_COMPOSE_FILE || 'compose.yaml',
    '--profile', profile, ...args];
}
function createExecutor(config, transport = runFile) {
  return async function execute(args, timeout = 240000, overrides = {}) {
    const env = { ...process.env, COMPOSE_PROFILES: '', DOCKER_HOST: 'unix:///var/run/docker.sock', ...overrides };
    const result = await transport('docker', args, {
      cwd: config.directory, timeout, maxBuffer: 1024 * 1024, windowsHide: true, env,
    });
    return String(result.stdout || '').trim();
  };
}
async function inspectServices(group, config, execute) {
  const inventory = JSON.parse(await execute(composeArgs(config.project, GROUPS[group].profile, 'config', '--format', 'json'), 30000));
  if (inventory.name !== config.project) throw new Error('Compose project identity mismatch');
  const { profile, names } = groupServices(config.project, group, inventory.services, config.traccarMode);
  const services = [];
  for (const name of names) {
    const ids = await execute(composeArgs(config.project, profile, 'ps', '-a', '-q', name), 15000);
    if (!ids) { services.push({ name, state: 'absent', health: null }); continue; }
    const id = ids.split(/\s+/)[0];
    const detail = JSON.parse(await execute(['inspect', '--format', '{{json .State}}', id], 15000));
    const completed = name.startsWith('traccar-db-prepare') && detail.Status === 'exited' && detail.ExitCode === 0;
    services.push({
      name,
      state: completed ? 'completed' : detail.Running ? 'running' : String(detail.Status || 'stopped'),
      health: detail.Health && typeof detail.Health.Status === 'string' ? detail.Health.Status : null,
    });
  }
  const active = services.some((service) => service.state === 'running');
  const healthy = services.every((service) => (service.state === 'running' || service.state === 'completed') &&
    (!service.health || service.health === 'healthy'));
  return { service: group, active, healthy, components: services };
}
function makeHandler(config, execute) {
  let busy = false;
  let lastStatus = Promise.resolve();
  const cache = new Map();
  const serializedStatus = (id) => {
    const existing = cache.get(id);
    if (existing && Date.now() - existing.when < 2500) return Promise.resolve(existing.value);
    const read = () => inspectServices(id, config, execute).then((value) => {
      cache.set(id, { when: Date.now(), value });
      return value;
    });
    const next = lastStatus.then(read, read);
    lastStatus = next.then(() => undefined, () => undefined);
    return next;
  };
  async function transition(group, action) {
    if (busy) return { status: 409, payload: { error: 'Another service operation is in progress' } };
    busy = true;
    cache.clear();
    try {
      const { profile } = groupServices(config.project, group);
      // Preflight the configured project and services before running any Docker mutation.
      const rendered = JSON.parse(await execute(
        composeArgs(config.project, profile, 'config', '--format', 'json'), 30000,
      ));
      if (rendered.name !== config.project) throw new Error('Compose project identity mismatch');
      const { names } = groupServices(config.project, group, rendered.services, config.traccarMode);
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
              if ((current.Running && (!current.Health || current.Health.Status === 'healthy')) ||
                  (name.startsWith('traccar-db-prepare') && current.Status === 'exited' && current.ExitCode === 0)) {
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
      const desiredActive = action === 'start';
      return { status: actual.active !== desiredActive || (desiredActive && !actual.healthy) ? 503 : 200, payload: actual };
    } catch {
      return { status: 503, payload: { error: 'Service operation failed; check host agent logs' } };
    } finally {
      busy = false;
      cache.clear();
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
    if (!authorized(req.headers['x-control-token'], config.token)) return send(401, { error: 'Unauthorized' });
    const match = /^\/v1\/services\/(kafka|traccar|nats|transcription)(?:\/(start|stop))?$/.exec(req.url || '');
    if (!match) return send(404, { error: 'Unknown resource' });
    if (req.method === 'GET' && !match[2]) {
      if (busy) return send(409, { error: 'Service transition in progress' });
      try { return send(200, await serializedStatus(match[1])); }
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
async function startController(env = process.env) {
  const config = optionsFromEnvironment(env);
  // Compose CLI runs inside this container using the exact host path mirror.
  // Never accept a project, file path, Docker command, or image from HTTP.
  process.env.SERVICE_CONTROL_COMPOSE_FILE = config.composeFile;
  const execute = createExecutor(config);
  if (!fs.existsSync('/var/run/docker.sock') || !fs.statSync('/var/run/docker.sock').isSocket())
    throw new Error('Docker Engine socket is not mounted in this service');
  // Fail startup when the Engine is unreachable rather than displaying a false healthy state.
  await execute(['version', '--format', '{{.Server.Version}}'], 20000);
  const server = http.createServer(makeHandler(config, execute));
  server.requestTimeout = 5000;
  server.headersTimeout = 6000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', resolve);
  });
  const close = () => server.close();
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
  return server;
}
if (require.main === module) {
  startController().catch((error) => {
    console.error('Service-control agent failed:', error.message);
    process.exitCode = 1;
  });
}
module.exports = { GROUPS, groupServices, validateProject, composeArgs, makeHandler, authorized, optionsFromEnvironment, startController };
