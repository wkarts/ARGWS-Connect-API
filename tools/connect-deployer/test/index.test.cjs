const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

const tool = path.resolve(__dirname, '..', 'index.cjs');
const { build, parseEnv, parseModules, hasComposeEnvFile, hasComposeServices, validate } = require(tool);

test('seleciona modulos sem ativar extended acidentalmente', () => {
  const result = build({
    flavor: 'develop',
    modules: 'operations,traccar',
    sets: [],
  });
  const env = parseEnv(result.env);
  assert.equal(env.get('COMPOSE_PROFILES'), 'operations,traccar');
  assert.equal(env.has('SPEECH_ENABLED'), false);
  assert.equal(env.has('MANAGER_FEATURE_TRANSCRIPTION'), false);
  assert.equal(env.get('TRACCAR_ENABLED'), 'true');
  assert.equal(env.get('TRACCAR_MODE'), 'internal');
  assert.equal(env.get('TRACCAR_TOKEN'), '');
  assert.notEqual(env.get('TRACCAR_ADMIN_PASSWORD'), '');
  assert.notEqual(env.get('TRACCAR_DATABASE_PASSWORD'), '');
  assert.notEqual(env.get('AUTHENTICATION_API_KEY'), '');
});

test('Traccar and speech start by default in fresh production; can be disabled', () => {
  const standard = parseEnv(build({ flavor: 'production', sets: [] }).env);
  assert.equal(standard.get('COMPOSE_PROFILES'), 'operations,traccar,transcription');
  assert.equal(standard.get('SPEECH_ENABLED'), 'true');
  assert.equal(standard.get('TRANSCRIPTION_ENABLED'), 'true');
  assert.equal(standard.get('DICTATION_ENABLED'), 'true');
  assert.equal(standard.has('SPEECH_WORKER_MODE'), false);
  assert.equal(standard.has('SPEECH_TRANSCRIPTION_REPLICAS'), false);
  const selected = parseEnv(build({ flavor: 'canonical', modules: 'transcription', sets: [] }).env);
  assert.equal(selected.get('COMPOSE_PROFILES'), 'transcription');
  assert.equal(selected.get('SPEECH_ENABLED'), 'true');
  assert.equal(selected.get('TRANSCRIPTION_ENABLED'), 'true');
  assert.equal(selected.get('DICTATION_ENABLED'), 'true');
  assert.equal(selected.get('TRANSCRIPTION_SERVICE_IMAGE'), 'ghcr.io/wkarts/connect-transcription-service:latest');
});

test('all flavors share one pool and respect an explicit dictation preference', () => {
  for (const flavor of ['develop', 'canary', 'homologation', 'production', 'canonical', 'dockge', 'cloudpanel']) {
    const result = build({ flavor, modules: 'transcription', sets: ['DICTATION_ENABLED=false'] });
    const env = parseEnv(result.env);
    assert.equal(env.get('DICTATION_ENABLED'), 'false');
    assert.equal(env.has('SPEECH_WORKER_MODE'), false);
    assert.equal(env.has('SPEECH_TRANSCRIPTION_REPLICAS'), false);
    assert.equal(env.get('SPEECH_S3_BUCKET_NAME'), '');
    assert.doesNotMatch(result.compose, /^  speech-dictation-worker/m);
    assert.match(result.compose, /^    scale: 1$/m);
  }
});

test('imported speech flags remain unchanged while old replica counts are reconciled', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'speech-deployer-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const initial = build({ flavor: 'develop', modules: 'transcription', sets: [
    'SPEECH_ENABLED=false', 'DICTATION_ENABLED=false', 'SPEECH_TRANSCRIPTION_REPLICAS=3',
    'SPEECH_S3_BUCKET_NAME=installed-private-speech',
  ] });
  const file = path.join(directory, 'installed.env');
  fs.writeFileSync(file, initial.env);
  const imported = parseEnv(build({ flavor: 'develop', fromEnv: file, sets: [] }).env);
  assert.equal(imported.get('SPEECH_ENABLED'), 'false');
  assert.equal(imported.get('DICTATION_ENABLED'), 'false');
  assert.equal(imported.get('SPEECH_TRANSCRIPTION_REPLICAS'), '3', 'keep installed legacy settings until explicitly migrated');
  assert.equal(imported.get('SPEECH_S3_BUCKET_NAME'), 'installed-private-speech');
  fs.writeFileSync(file, initial.env.replace(/^SPEECH_S3_BUCKET_NAME=.*\n/m, ''));
  const withoutBucket = parseEnv(build({ flavor: 'develop', fromEnv: file, sets: [] }).env);
  assert.equal(withoutBucket.get('SPEECH_S3_BUCKET_NAME'), '', 'old installs derive the private bucket at runtime');
});

test('legacy speech flags are retained only when the operator explicitly sets them', () => {
  const options = { flavor: 'develop', modules: 'transcription', sets: ['SPEECH_TRANSCRIPTION_REPLICAS=3'] };
  const explicit = parseEnv(build(options).env);
  assert.equal(explicit.get('SPEECH_TRANSCRIPTION_REPLICAS'), '3');
  const clean = parseEnv(build({ flavor: 'develop', modules: 'transcription', sets: [] }).env);
  assert.equal(clean.has('SPEECH_TRANSCRIPTION_REPLICAS'), false);
});

test('extended seleciona NATS e Kafka', () => {
  assert.deepEqual(parseModules('extended'), ['nats', 'kafka', 'extended']);
  const result = build({ flavor: 'production', modules: 'extended', sets: [] });
  assert.equal(parseEnv(result.env).get('COMPOSE_PROFILES'), 'nats,kafka,extended');
});

test('new deployments use only Compose and .env without a Docker controller', () => {
  const result = build({ flavor:'develop', sets:[] });
  assert.equal(parseEnv(result.env).get('COMPOSE_PROFILES'),'operations,traccar,transcription');
  assert.doesNotMatch(result.compose,/service-control|docker\.sock|systemctl|SERVICE_CONTROL_/);
});

test('new Deployer packages omit disabled transport flags without removing enabled Traccar/ASR', () => {
  const env = parseEnv(build({ flavor: 'production', sets: [] }).env);
  for (const key of ['PUSHER_ENABLED', 'SQS_ENABLED', 'NATS_ENABLED',
    'KAFKA_ENABLED', 'MYSQL_SERVICE_ENABLED',
    'SERVICE_CONTROL_TOKEN', 'SERVICE_CONTROL_URL']) {
    assert.equal(env.has(key), false, key);
  }
  assert.equal(env.get('DATABASE_PROVIDER'), 'postgresql');
  assert.equal(env.get('TRACCAR_ENABLED'), 'true');
  assert.equal(env.get('SPEECH_ENABLED'), 'true');
  assert.equal(env.get('TRACCAR_DATABASE_MODE'), 'shared');
  assert.ok(env.get('TRACCAR_ADMIN_PASSWORD').length >= 32);
  assert.ok(env.get('TRACCAR_DATABASE_PASSWORD').length >= 32);
  const manual = parseEnv(build({ flavor: 'production', sets: ['SQS_ENABLED=false'] }).env);
  assert.equal(manual.get('SQS_ENABLED'), 'false');
});

test('Canary has an isolated project, URL, network and ports', () => {
  const env = parseEnv(build({flavor:'canary', sets:[]}).env);
  assert.equal(env.get('COMPOSE_PROJECT_NAME'),'argws-connect-canary');
  assert.match(env.get('DATABASE_CONNECTION_URI'),/argws_connect_canary/);
  assert.equal(env.get('ARGWS_CONNECT_API_HOST_PORT'),'38084');
  assert.equal(env.get('ARGWS_CONNECT_DOCS_HOST_PORT'),'38184');
  assert.match(env.get('SERVER_URL'),/canary/);
  assert.equal(env.get('COMPOSE_PROFILES'),'operations,traccar,transcription');
});

test('offline import identifies environment and reuses secrets without SSH or Docker mutations', (t) => {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'connect-import-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const initial=build({flavor:'canary',sets:[]});
  fs.writeFileSync(path.join(directory,'compose.yaml'),initial.compose);
  const apiKey='existing-api-secret-do-not-change';
  fs.writeFileSync(path.join(directory,'.env'),initial.env.replace(/^AUTHENTICATION_API_KEY=.*/m,'AUTHENTICATION_API_KEY='+apiKey)+'CUSTOM_USER_PARAMETER=safe-value\n');
  const inspection=require(tool).inspectInstallation({importDir:directory,json:false});
  assert.equal(inspection.detectedFlavor,'canary');
  assert.equal(inspection.requiresSSH,false);
  assert.equal(inspection.project,'argws-connect-canary');
  const edited=build({importDir:directory,modules:'operations,traccar,transcription,pusher',sets:[]});
  assert.equal(parseEnv(edited.env).get('AUTHENTICATION_API_KEY'),apiKey);
  assert.equal(parseEnv(edited.env).get('CUSTOM_USER_PARAMETER'),'safe-value');
  assert.equal(parseEnv(edited.env).get('PUSHER_ENABLED'),'true');
  assert.equal(parseEnv(edited.env).get('NATS_ENABLED'),'false', 'preserve the imported disabled broker flag');
  assert.match(edited.compose,/api-argws-connect-canary:/);
  assert.doesNotMatch(edited.compose,/service-control|docker\.sock/);
  assert.throws(()=>build({importDir:directory,modules:'operations,traccar,transcription,unknown',sets:[]}),/desconhecido/);
});

test('Deployer respects dedicated Traccar DB selection while leaving shared mode separate', () => {
  const shared = parseEnv(build({ flavor:'production', modules:'operations,traccar', sets:[] }).env);
  const dedicated = parseEnv(build({
    flavor:'production', modules:'operations,traccar', sets:['TRACCAR_DATABASE_MODE=dedicated'],
  }).env);
  assert.equal(shared.get('TRACCAR_DATABASE_MODE'),'shared');
  assert.equal(shared.get('TRACCAR_DATABASE_HOST'),'postgres-argws-connect-production');
  assert.equal(shared.get('TRACCAR_LEGACY_DB_PROFILE'),'traccar-dedicated');
  assert.equal(dedicated.get('TRACCAR_DATABASE_MODE'),'dedicated');
  assert.equal(dedicated.get('TRACCAR_DATABASE_HOST'),'traccar-postgres-argws-connect-production');
  assert.equal(dedicated.get('TRACCAR_LEGACY_DB_PROFILE'),'traccar');
  const disabled = parseEnv(build({ flavor:'production',modules:'operations',sets:[] }).env);
  assert.equal(disabled.get('TRACCAR_ENABLED'),'false');
  assert.equal(disabled.has('SPEECH_ENABLED'),false,'new optional speech disabled state is implicit in lean env');
  assert.equal(disabled.get('COMPOSE_PROFILES'),'operations');
});

test('disabled transports remain in full deployment for later selection', () => {
  const result=build({flavor:'production',sets:[]});
  for(const name of ['nats','kafka','zookeeper','transcription-service','traccar']){
    assert.ok(result.compose.includes('  '+name+'-argws-connect-production:'), name);
  }
  assert.equal(parseEnv(result.env).get('SQS_ENABLED')||'','');
  assert.equal(parseEnv(result.env).get('PUSHER_ENABLED')||'','');
});

test('bloqueia token Traccar igual a chave da API', () => {
  assert.throws(() => build({
    flavor: 'develop',
    modules: 'traccar',
    traccarAuth: 'token',
    traccarToken: 'same-secret',
    sets: ['AUTHENTICATION_API_KEY=same-secret'],
  }), /nao pode reutilizar/);
});

test('gera somente compose.yaml e .env e valida a saida', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'argws-connect-deployer-'));
  execFileSync(process.execPath, [tool, 'generate', '--flavor', 'develop', '--modules', 'operations,traccar', '--output', directory], { stdio: 'pipe' });
  assert.deepEqual(fs.readdirSync(directory).sort(), ['.env', 'compose.yaml']);
  execFileSync(process.execPath, [tool, 'validate', '--directory', directory], { stdio: 'pipe' });
  const envMode = fs.statSync(path.join(directory, '.env')).mode & 0o777;
  if (process.platform !== 'win32') {
    assert.equal(envMode, 0o600);
  }
});

test('importa env sem reordenar linhas', () => {
  const input = '# cabecalho\nFOO=um\n\nBAR=dois\n';
  const result = require(tool).setEnv(input, { FOO: 'tres', NEW_VALUE: 'quatro' });
  assert.equal(result, '# cabecalho\nFOO=tres\n\nBAR=dois\nNEW_VALUE=quatro\n');
});

test('valida secoes Compose sem regex ambigua', () => {
  assert.equal(hasComposeServices('name: app\nservices:\n  api:\n'), true);
  assert.equal(hasComposeServices('name: app\nvolumes:\n'), false);
  assert.equal(hasComposeEnvFile('services:\n  api:\n    env_file: [.env]\n'), true);
  assert.equal(hasComposeEnvFile('services:\n  api:\n    env_file:\n      - .env\n'), true);
  assert.equal(hasComposeEnvFile('services:\n  api:\n    environment:\n      FOO: bar\n'), false);
});
