#!/usr/bin/env python3
"""Contract: a self-contained control service in each Compose distribution."""
import unittest
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parents[1]
COMPOSES = [
    'docker-compose.yaml', 'docker-compose.dev.yaml',
    'deploy/develop/compose.yaml', 'deploy/production/compose.yaml',
    'deploy/homologation/compose.yaml', 'deploy/canonical/compose.yaml',
    'deploy/dockge/compose.yaml', 'deploy/cloudpanel/docker-compose.yml',
    'deploy/fersoft/develop/compose.yaml', 'deploy/fersoft/production/compose.yaml',
]


class ControllerDeployment(unittest.TestCase):
    def test_each_compose_contains_isolated_controller_and_only_one_docker_socket_mount(self):
        for path in COMPOSES:
            with self.subTest(compose=path):
                cfg = yaml.safe_load((ROOT / path).read_text(encoding='utf-8'))
                services = cfg['services']
                controllers = [(name, item) for name, item in services.items()
                               if name == 'service-control' or name.startswith('service-control-')]
                self.assertEqual(len(controllers), 1, path)
                name, controller = controllers[0]
                self.assertEqual(controller['profiles'], ['control'])
                self.assertEqual(controller.get('ports'), None)
                self.assertEqual(controller['read_only'], True)
                self.assertIn('ALL', controller['cap_drop'])
                self.assertIn('no-new-privileges:true', controller['security_opt'])
                self.assertIn('argws-connect-service-control:', controller['image'])
                self.assertEqual(controller['environment']['SERVICE_CONTROL_PORT'], '8787')
                self.assertTrue(any('SERVICE_CONTROL_STACK_HOST_PATH' in str(v) for v in controller['volumes']))
                self.assertTrue(any('/var/run/docker.sock' in str(v) for v in controller['volumes']))
                self.assertTrue(any('service-control' in str(net) for net in controller['networks'].values()))
                for other, service in services.items():
                    if other == name:
                        continue
                    self.assertNotIn('docker.sock', str(service.get('volumes', [])), (path, other))
                self.assertTrue(any(
                    service_name == 'mysql' or service_name.startswith('mysql-')
                    for service_name in services
                ))
                # docker-compose.dev.yaml is a development overlay: its
                # PostgreSQL database belongs to the underlying stack.
                # It must NOT be synthesized as an extra database here.
                if path != 'docker-compose.dev.yaml':
                    self.assertTrue(any(
                        service_name == 'postgres' or service_name.startswith('postgres-')
                        for service_name in services
                    ))

    def test_mysql_postgres_cannot_be_managed_by_sidecar(self):
        source = (ROOT / 'operations-agent/service-control-host.cjs').read_text(encoding='utf-8')
        groups = source.split('const GROUPS = Object.freeze({', 1)[1].split('});', 1)[0]
        for forbidden in ('mysql:', 'postgres:', 'pusher:', 'sqs:', 'api:'):
            self.assertNotIn(forbidden, groups)
        self.assertIn("kafka:", groups)
        self.assertIn("traccar:", groups)


if __name__ == '__main__':
    unittest.main()
