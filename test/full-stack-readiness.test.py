#!/usr/bin/env python3
"""Regression guards for one-shot Compose initializers versus running services."""
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'scripts/check-full-stack-runtime.py'
spec = importlib.util.spec_from_file_location('full_stack_readiness', SOURCE)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def container(name, status, code=0, healthy='not-configured', oom=False, restarting=False):
    return {
        'Config': {'Labels': {'com.docker.compose.service': name}},
        'State': {
            'Status': status,
            'Running': status == 'running',
            'Restarting': restarting,
            'OOMKilled': oom,
            'ExitCode': code,
            'Health': {'Status': healthy},
        },
        'RestartCount': 0,
    }


class FullStackReadiness(unittest.TestCase):
    def test_successful_traccar_init_is_ready_alongside_healthy_containers(self):
        containers = [
            container('mysql-volume-init-argws-connect-production', 'running', healthy='healthy'),
            container('postgres-argws-connect-production', 'running', healthy='healthy'),
            container('mysql-argws-connect-production', 'running', healthy='healthy'),
        ]
        ready, states = module.assess(containers, [i['Config']['Labels']['com.docker.compose.service'] for i in containers])
        self.assertTrue(ready)
        self.assertTrue(states['mysql-volume-init-argws-connect-production']['ready'])

    def test_unnamed_compose_mysql_initializer_remains_healthy(self):
        ready, states = module.assess([container('mysql-volume-init', 'running', healthy='healthy')], ['mysql-volume-init'])
        self.assertTrue(ready)
        self.assertTrue(states['mysql-volume-init']['ready'])

    def test_failed_or_oom_initializer_remains_blocking(self):
        for code, oom in [(1, False), (137, True), (0, True)]:
            with self.subTest(code=code, oom=oom):
                ready, _ = module.assess(
                    [container('mysql-volume-init-argws-connect-production', 'exited', code=code, oom=oom)],
                    ['mysql-volume-init-argws-connect-production'],
                )
                self.assertFalse(ready)

    def test_unrelated_exited_process_never_counts_as_healthy(self):
        for name in ['api-argws-connect-production', 'postgres-argws-connect-production', 'rabbitmq-argws-connect-production']:
            with self.subTest(name=name):
                ready, states = module.assess([container(name, 'exited', code=0)], [name])
                self.assertFalse(ready)
                self.assertFalse(states[name]['ready'])

    def test_running_unhealthy_or_missing_service_still_fails(self):
        expected = ['api-argws-connect-production', 'mysql-volume-init-argws-connect-production']
        ready, _ = module.assess([container(expected[0], 'running', healthy='unhealthy')], expected)
        self.assertFalse(ready)
        ready, _ = module.assess([container(expected[0], 'running', healthy='healthy')], expected)
        self.assertFalse(ready)


if __name__ == '__main__':
    unittest.main()
