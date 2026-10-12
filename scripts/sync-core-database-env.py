#!/usr/bin/env python3
"""Synchronize database-only startup defaults in published environment examples.

This script only edits versioned env.example files. Existing .env files, credentials,
volumes, session stores and Docker runtimes are never opened or modified.
"""
import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    '.env.example',
    'env.example',
    'deploy/develop/env.example',
    'deploy/canary/env.example',
    'deploy/production/env.example',
    'deploy/homologation/env.example',
    'deploy/canonical/env.example',
    'deploy/dockge/env.example',
    'deploy/dockge/.env.example',
    'deploy/cloudpanel/env.example',
    'deploy/cloudpanel/.env.example',
    'deploy/fersoft/develop/env.example',
    'deploy/fersoft/production/env.example',
)


def replace_one(source: str, key: str, value: str) -> str:
    lines = source.splitlines(keepends=True)
    matches = [i for i, line in enumerate(lines) if line.startswith(key + '=')]
    if len(matches) > 1:
        raise ValueError(f'Duplicate variable: {key}')
    if matches:
        newline = '\n' if lines[matches[0]].endswith('\n') else ''
        lines[matches[0]] = f'{key}={value}{newline}'
    else:
        if lines and not lines[-1].endswith('\n'):
            lines[-1] += '\n'
        lines.append(f'{key}={value}\n')
    return ''.join(lines)


def generate(root: Path = ROOT) -> dict[str, str]:
    updates = {}
    for path in FILES:
        old = (root / path).read_text(encoding='utf-8')
        expected_profiles = ('traccar,transcription' if path == 'deploy/canonical/env.example'
                             else 'operations,traccar,transcription')
        new = replace_one(old, 'COMPOSE_PROFILES', expected_profiles)
        # Only the example files are normalized. Upgrades never rewrite the
        # actual deployed .env or mutate provider-specific database volumes.
        for key, value in {
            'MYSQL_SERVICE_ENABLED': 'false',
            'TRACCAR_ENABLED': 'true',
            'TRACCAR_MODE': 'internal',
            'TRACCAR_REPLICAS': '1',
            'TRANSCRIPTION_ENABLED': 'true',
            'SPEECH_ENABLED': 'true',
            'DICTATION_ENABLED': 'true',
            'MANAGER_FEATURE_TRANSCRIPTION': 'true',
            'NATS_ENABLED': 'false',
            'KAFKA_ENABLED': 'false',
            'KAFKA_AUTO_CREATE_TOPICS': 'false',
            'PUSHER_ENABLED': 'false',
            'SQS_ENABLED': 'false',
        }.items():
            new = replace_one(new, key, value)
        retired = ('SERVICE_CONTROL_URL', 'SERVICE_CONTROL_TOKEN',
                   'SERVICE_CONTROL_STACK_HOST_PATH', 'SERVICE_CONTROL_IMAGE')
        new = ''.join(line for line in new.splitlines(keepends=True)
                      if not any(line.startswith(key + '=') for key in retired))
        updates[path] = new
    return updates


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--root', type=Path, default=ROOT)
    options = parser.parse_args()
    changes = []
    for path, expected in generate(options.root).items():
        actual = (options.root / path).read_text(encoding='utf-8')
        if actual != expected:
            changes.append(path)
            if not options.check:
                (options.root / path).write_text(expected, encoding='utf-8')
    if options.check and changes:
        raise SystemExit('Database environment contracts out of sync: ' + ', '.join(changes))
    print('Database example environment contracts verified' if options.check else f'{len(changes)} env templates aligned')


if __name__ == '__main__':
    main()
