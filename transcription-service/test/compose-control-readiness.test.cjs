'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const paths = [
  'docker-compose.yaml', 'docker-compose.dev.yaml',
  'deploy/production/compose.yaml', 'deploy/develop/compose.yaml',
  'deploy/canonical/compose.yaml', 'deploy/homologation/compose.yaml',
  'deploy/dockge/compose.yaml', 'deploy/cloudpanel/docker-compose.yml',
  'deploy/fersoft/production/compose.yaml', 'deploy/fersoft/develop/compose.yaml',
];

test('optional speech waits for the API control authority across every deploy', () => {
  for (const file of paths) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const worker = source.match(/^  (transcription-service[\w-]*):/m);
    const api = source.match(/^  (api[\w-]*):/m);
    assert.ok(worker && api, file + ': missing expected services');
    const beginning = source.indexOf(worker[0]);
    const next = source.slice(beginning + worker[0].length).search(/\n  [a-z][\w-]*:/);
    const section = next < 0 ? source.slice(beginning) : source.slice(beginning, beginning + worker[0].length + next);
    assert.match(section, /profiles:\s*\n\s*-\s*transcription/, file);
    assert.match(section, new RegExp('\\n      ' + api[1] + ':\\n        condition: service_healthy'), file);
    assert.match(section, /SPEECH_CONTROL_PROBE_INTERVAL_MS: \$\{SPEECH_CONTROL_PROBE_INTERVAL_MS:-2500\}/, file);
  }
});
