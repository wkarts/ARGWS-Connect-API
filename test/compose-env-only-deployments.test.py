#!/usr/bin/env python3
"""Deployment packages must run with Compose, .env and persisted volumes only."""
import importlib.util
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def env_values(path):
    values = {}
    for raw in path.read_text(encoding='utf-8').splitlines():
        line = raw.strip()
        if line and not line.startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            values[key] = value
    return values


def command_text(service):
    value = service.get('command', '')
    return value[0] if isinstance(value, list) and len(value) == 1 else value


class ComposeEnvOnlyDeploymentTests(unittest.TestCase):
    def test_deploy_tree_has_no_host_executables_or_full_stack_fork(self):
        forbidden = {'.py', '.sh', '.cjs'}
        files = [path for path in (ROOT / 'deploy').rglob('*') if path.is_file()]
        self.assertFalse(
            [path.relative_to(ROOT).as_posix() for path in files if path.suffix in forbidden],
            'deployment files must not require host executables',
        )
        self.assertFalse([path for path in (ROOT / 'deploy').rglob('full-stack') if path.is_dir()])

    def test_fersoft_directories_contain_only_compose_and_environment_template(self):
        for channel in ('develop', 'production'):
            folder = ROOT / 'deploy' / 'fersoft' / channel
            self.assertEqual({path.name for path in folder.iterdir() if path.is_file()}, {'compose.yaml', 'env.example'})

    def test_fersoft_production_is_complete_but_optional_by_default(self):
        environment=env_values(ROOT/'deploy/fersoft/production/env.example')
        self.assertEqual(environment['COMPOSE_PROFILES'],'operations')
        self.assertEqual(environment['DATABASE_PROVIDER'],'postgresql')
        self.assertEqual(environment['TRACCAR_MODE'],'disabled')
        for key in ('SQS_ENABLED','PUSHER_ENABLED','TRACCAR_ENABLED','TRANSCRIPTION_ENABLED','SPEECH_ENABLED','MANAGER_FEATURE_TRANSCRIPTION','DICTATION_ENABLED','MYSQL_SERVICE_ENABLED'):
            self.assertEqual(environment[key],'false',key)
        for key in ('NATS_ENABLED','KAFKA_ENABLED','TRACCAR_INTERNAL_URL','TRACCAR_DATABASE_PASSWORD','TRACCAR_ADMIN_PASSWORD'):
            self.assertNotIn(key,environment)
        self.assertEqual(environment['TRANSCRIPTION_PROVIDER'],'openai')
        self.assertEqual(environment['FINDHUB_MIN_TRACKING_INTERVAL_SECONDS'],'30')
        services=yaml.safe_load((ROOT/'deploy/fersoft/production/compose.yaml').read_text())['services']
        suffix='-fersoft-connect-production'
        expected={'api','docs','postgres','redis','rabbitmq','minio','operations','mysql','mysql-volume-init','transcription-service'}
        self.assertEqual(set(services),{name+suffix for name in expected})
        self.assertFalse(any('docker.sock' in str(volume) for service in services.values() for volume in service.get('volumes',[]) or []))
        for name in ('operations','mysql','mysql-volume-init','transcription-service'):
            profile='mysql' if name=='mysql-volume-init' else 'transcription' if name=='transcription-service' else name
            self.assertEqual(services[name+suffix]['profiles'],[profile])
        self.assertNotIn('profiles',services['postgres'+suffix])
        self.assertNotIn('ports',services['docs'+suffix])
        self.assertEqual(services['postgres'+suffix]['volumes'], ['${ARGWS_CONNECT_POSTGRES_DATA_PATH:-./volumes/postgres}:/var/lib/postgresql/data'])
        self.assertNotIn('TRACCAR_INTERNAL_URL',services['api'+suffix]['environment'])
        self.assertFalse(any(':/models' in str(v) for v in services['api'+suffix].get('volumes',[]) or []))
        init=services['mysql-volume-init'+suffix]
        self.assertEqual(init['restart'],'unless-stopped')
        self.assertIn('chown --no-dereference --recursive 1001:0',command_text(init))
        self.assertEqual(services['mysql'+suffix]['depends_on']['mysql-volume-init'+suffix]['condition'],'service_healthy')

    def test_develop_transcription_is_available_but_not_started_by_default(self):
        environment = env_values(ROOT / 'deploy/develop/env.example')
        profiles = [item.strip() for item in environment['COMPOSE_PROFILES'].split(',') if item.strip()]
        self.assertNotIn('transcription', profiles)
        self.assertEqual(environment['TRANSCRIPTION_ENABLED'], 'false')
        self.assertEqual(environment['TRANSCRIPTION_PROVIDER'], 'openai')
        self.assertEqual(environment['SPEECH_ENABLED'], 'false')
        self.assertEqual(environment['MANAGER_FEATURE_TRANSCRIPTION'], 'false')

        develop = yaml.safe_load((ROOT / 'deploy/develop/compose.yaml').read_text(encoding='utf-8'))
        worker = develop['services']['transcription-service-argws-connect-develop']
        self.assertEqual(worker['profiles'], ['transcription'])

        self.assertNotIn('SPEECH_WORKER_MODE', worker['environment'])
        self.assertFalse([name for name in develop['services'] if 'dictation-worker' in name])

    def test_transcription_is_available_in_every_application_deployment(self):
        layouts = {
            'docker-compose.yaml': '.env.example',
            'docker-compose.dev.yaml': '.env.example',
            'deploy/production/compose.yaml': 'deploy/production/env.example',
            'deploy/develop/compose.yaml': 'deploy/develop/env.example',
            'deploy/canonical/compose.yaml': 'deploy/canonical/env.example',
            'deploy/cloudpanel/docker-compose.yml': 'deploy/cloudpanel/env.example',
            'deploy/dockge/compose.yaml': 'deploy/dockge/env.example',
            'deploy/homologation/compose.yaml': 'deploy/homologation/env.example',
            'deploy/fersoft/production/compose.yaml': 'deploy/fersoft/production/env.example',
            'deploy/fersoft/develop/compose.yaml': 'deploy/fersoft/develop/env.example',
        }
        for compose_file, environment_file in layouts.items():
            with self.subTest(compose=compose_file):
                services = yaml.safe_load((ROOT / compose_file).read_text(encoding='utf-8'))['services']
                workers = [value for name, value in services.items() if name.startswith('transcription-service')]
                self.assertEqual(len(workers), 1)
                self.assertEqual(workers[0]['profiles'], ['transcription'])
                self.assertNotIn('SPEECH_WORKER_MODE', workers[0]['environment'])
                self.assertEqual(workers[0]['environment']['SPEECH_GLOBAL_CONCURRENCY'], '${SPEECH_GLOBAL_CONCURRENCY:-1}')
                self.assertEqual(workers[0]['scale'], 1, 'old replica settings cannot multiply resident models')
                self.assertEqual(workers[0]['memswap_limit'], workers[0]['mem_limit'])
                self.assertEqual(workers[0]['cgroup_parent'], '${SPEECH_CGROUP_PARENT:-}')
                self.assertTrue(workers[0]['init'])
                self.assertEqual(workers[0]['restart'], 'on-failure:3')
                self.assertFalse(workers[0].get('ports'), 'speech requests use the internal queue, not a public port')
                self.assertIsInstance(workers[0].get('volumes', []), list, 'Docker Compose rejects an explicit null volumes key')
                self.assertIn('noexec,nosuid,nodev', workers[0]['tmpfs'][0])
                self.assertNotIn('SPEECH_INFERENCE_THREADS',workers[0]['environment'])
                self.assertIn('openai', workers[0]['environment']['SPEECH_PROVIDER'])
                self.assertFalse(any('/models:ro' in str(volume) for volume in workers[0].get('volumes',[]) or []))
                self.assertFalse([name for name in services if 'dictation-worker' in name])
                api = next(value for name, value in services.items() if name == 'api' or name.startswith('api-'))
                for flag in ('SPEECH_ENABLED', 'TRANSCRIPTION_ENABLED', 'MANAGER_FEATURE_TRANSCRIPTION'):
                    self.assertIn('${', api['environment'][flag], (compose_file, flag))
                self.assertEqual(api['environment']['DICTATION_ENABLED'], '${DICTATION_ENABLED:-false}')
                self.assertEqual(workers[0]['environment']['DICTATION_ENABLED'], api['environment']['DICTATION_ENABLED'])
                self.assertEqual(api['environment']['SPEECH_S3_BUCKET_NAME'], '${SPEECH_S3_BUCKET_NAME:-}')
                self.assertEqual(workers[0]['environment']['SPEECH_S3_BUCKET_NAME'], api['environment']['SPEECH_S3_BUCKET_NAME'])
                self.assertFalse(any('/models' in str(volume) for volume in api.get('volumes', []) or []))
                env = env_values(ROOT / environment_file)
                enabled = False
                self.assertEqual('transcription' in env.get('COMPOSE_PROFILES', '').split(','), enabled)
                for flag in ('TRANSCRIPTION_ENABLED', 'SPEECH_ENABLED', 'DICTATION_ENABLED', 'MANAGER_FEATURE_TRANSCRIPTION'):
                    self.assertEqual(env[flag], str(enabled).lower())
                self.assertNotIn('SPEECH_TRANSCRIPTION_REPLICAS', env)
                self.assertEqual(env['SPEECH_S3_BUCKET_NAME'], '', 'derive the private bucket from each installation at runtime')
                self.assertEqual(env['SPEECH_GLOBAL_CONCURRENCY'], '1')
                self.assertEqual(env['SPEECH_SERVICE_TMPFS_SIZE'], '128m')
                self.assertEqual(env['SPEECH_MAX_PENDING_JOBS'], '50')
                self.assertEqual(env['SPEECH_MAX_PENDING_JOBS_PER_INSTANCE'], '5')
                self.assertEqual(env['DICTATION_MAX_DURATION_SECONDS'], '60')
                self.assertEqual(env['DICTATION_JOB_DEADLINE_SECONDS'], '120')

    def test_cloud_canary_remains_opt_in(self):
        env=env_values(ROOT/'deploy/canary/env.example')
        self.assertEqual(env['SPEECH_PROVIDER'],'openai')
        self.assertEqual(env['SPEECH_MODEL'],'whisper-1')
        self.assertEqual(env['SPEECH_OPENAI_API_KEY'],'')
        self.assertEqual(env['SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON'],'')
        self.assertNotIn('transcription',env['COMPOSE_PROFILES'].split(','))
        self.assertFalse((ROOT/'deploy/speech/canary-whisper-cpp.env.example').exists())

    def test_host_budget_is_opt_in_and_shared_above_container_limits(self):
        override = yaml.safe_load((ROOT / 'deploy/speech/host-budget.compose.yaml').read_text())
        parent = override['services']['transcription-service']['cgroup_parent']
        self.assertTrue(parent.startswith('${SPEECH_CGROUP_PARENT:?'))
        unit = (ROOT / 'deploy/speech/connect-speech.slice.example').read_text()
        self.assertIn('[Slice]', unit)
        self.assertIn('MemoryMax=2560M', unit)
        self.assertIn('MemorySwapMax=0', unit)
        self.assertIn('CPUQuota=200%', unit)
        self.assertIn('TasksMax=256', unit)
        for template in ('deploy/develop/env.example', 'deploy/production/env.example',
                         'deploy/fersoft/develop/env.example', 'deploy/fersoft/production/env.example'):
            self.assertEqual(env_values(ROOT / template)['SPEECH_CGROUP_PARENT'], '')

    def test_bootstraps_are_inside_images_or_compose_not_host_mounts(self):
        raw = (ROOT / 'deploy/fersoft/production/compose.yaml').read_text(encoding='utf-8')
        self.assertNotIn('traccar-bootstrap-fersoft-connect-production:', raw)
        self.assertIn('entrypoint:', raw)
        self.assertNotIn('traccar-bootstrap.cjs', raw)
        self.assertNotIn('/scripts/', raw)
        self.assertNotIn('../', raw)

    def test_postgres_default_and_heavy_services_optional(self):
        source = load('sync_core_database_env', ROOT / 'scripts/sync-core-database-env.py')
        for relative, expected in source.generate().items():
            with self.subTest(path=relative):
                self.assertEqual((ROOT / relative).read_text(encoding='utf-8'), expected)
                env = env_values(ROOT / relative)
                profiles = env['COMPOSE_PROFILES'].split(',')
                self.assertNotIn('mysql', profiles)
                self.assertEqual(env['MYSQL_SERVICE_ENABLED'], 'false')
                for key in ('KAFKA_ENABLED', 'NATS_ENABLED', 'PUSHER_ENABLED', 'SQS_ENABLED'):
                    if key in env:
                        self.assertEqual(env[key], 'false', (relative, key))
                self.assertNotIn('transcription', profiles)
                self.assertNotIn('traccar', profiles)
                self.assertEqual(env['TRACCAR_ENABLED'], 'false')
                self.assertEqual(env['SPEECH_ENABLED'], 'false')

    def test_fersoft_generator_is_synchronized(self):
        sync = load('sync_fersoft', ROOT / 'scripts/sync-fersoft-deployments.py')
        for relative, content in sync.generate().items():
            self.assertEqual((ROOT / relative).read_text(encoding='utf-8'), content, relative)


if __name__ == '__main__':
    unittest.main()
