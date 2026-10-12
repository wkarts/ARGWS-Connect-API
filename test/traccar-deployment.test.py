import importlib.util,json,unittest,subprocess,re
from pathlib import Path
import yaml
ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('prepare',ROOT/'scripts/prepare-traccar-env.py');m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class TraccarDeployment(unittest.TestCase):
 def test_disabled_no_secrets_or_profile_required(self):
  out=m.prepare('KEEP=unchanged\nCOMPOSE_PROFILES=operations\n');e=m.parse(out)
  self.assertEqual(e['TRACCAR_ENABLED'],'false');self.assertEqual(e['TRACCAR_ADMIN_PASSWORD'],'');self.assertEqual(e['COMPOSE_PROFILES'],'operations');self.assertNotIn('TRACCAR_PUBLIC_URL',e)
 def test_internal_generates_once_preserves_other_configuration(self):
  text='# comment\nWHATSAPP_TOKEN=private\nTRACCAR_ENABLED=true\nTRACCAR_MODE=internal\nCOMPOSE_PROFILES=operations,docs\n'
  out=m.prepare(text);e=m.parse(out);self.assertGreaterEqual(len(e['TRACCAR_ADMIN_PASSWORD']),32);self.assertEqual(m.prepare(out),out);self.assertIn('WHATSAPP_TOKEN=private',out);self.assertEqual(e['COMPOSE_PROFILES'],'operations,docs,traccar');self.assertEqual(e['TRACCAR_REPLICAS'],'1')
 def test_external_does_not_start_internal_service(self):
  e=m.parse(m.prepare('TRACCAR_ENABLED=true\nTRACCAR_MODE=external\nCOMPOSE_PROFILES=operations,traccar\nTRACCAR_TOKEN=secret\n'))
  self.assertEqual(e['COMPOSE_PROFILES'],'operations');self.assertEqual(e['TRACCAR_REPLICAS'],'0');self.assertEqual(e['TRACCAR_TOKEN'],'secret')
 def test_duplicate_secret_rejected_without_replacing(self):
  with self.assertRaises(ValueError):m.prepare('TRACCAR_ADMIN_PASSWORD=a\nTRACCAR_ADMIN_PASSWORD=b\n')
 def test_invalid_existing_secret_is_not_rotated(self):
  with self.assertRaises(ValueError):m.prepare('TRACCAR_ENABLED=true\nTRACCAR_MODE=internal\nTRACCAR_ADMIN_PASSWORD=short\n')
 def test_generation_idempotent_and_in_all_actual_api_stacks(self):
  subprocess.run(['python3','scripts/sync-traccar-deployments.py','--check'],cwd=ROOT,check=True)
  inv=json.loads((ROOT/'docs/deployment/traccar-inventory.json').read_text());self.assertEqual(len(inv['apiComposeFiles']),9);self.assertEqual(inv['unsupportedComposeFiles'],[])
  for name in inv['apiComposeFiles']:
   text=(ROOT/name).read_text();start=text.index('  # BEGIN OPTIONAL TRACCAR');end=text.index('  # END OPTIONAL TRACCAR')
   block=text[start:end];self.assertNotIn('TRACCAR_PUBLIC_URL',text,name);self.assertNotIn('    ports:',block);self.assertIn('SERVER_STATISTICS: ""',block);self.assertIn('argws-connect-traccar:6.15.3-alpine',block)
   if 'swarm' in name:self.assertIn('replicas: ${TRACCAR_REPLICAS:-0}',block)
   else:self.assertEqual(block.count('profiles: [traccar]'),3)
   before=text[:start];self.assertNotRegex(before,r'depends_on:[^\n]*traccar')
 def test_all_deployments_embed_bootstrap_without_host_source_file(self):
  inventory=json.loads((ROOT/'docs/deployment/traccar-inventory.json').read_text())['apiComposeFiles']
  generated=['deploy/fersoft/develop/compose.yaml','deploy/fersoft/production/compose.yaml']
  files=inventory+generated;self.assertEqual(len(files),11)
  code_extensions=('.cjs','.mjs','.js','.ts','.py','.sh')
  for name in files:
   raw=(ROOT/name).read_text();self.assertNotIn('traccar-bootstrap.cjs',raw,name)
   services=yaml.safe_load(raw)['services']
   bootstrap=[service for service_name,service in services.items() if service_name.startswith('traccar-bootstrap')]
   self.assertEqual(len(bootstrap),1,name);entrypoint=bootstrap[0].get('entrypoint')
   self.assertEqual(entrypoint,['/bin/sh','-ec'],name)
   command=bootstrap[0].get('command');command=command[0] if isinstance(command,list) else command
   self.assertIn("node - <<'NODE'",command,name);self.assertIn('Traccar interno validado.',command,name);self.assertIn('traccar-bootstrap-ready',command,name)
   self.assertIn('healthcheck',bootstrap[0],name)
   databases=[service for service_name,service in services.items() if service_name.startswith('traccar-postgres')]
   self.assertEqual(len(databases),1,name);database=databases[0]
   self.assertEqual(database.get('entrypoint'),['/bin/bash','-ec'],name)
   command=database.get('command');command=command[0] if isinstance(command,list) else command
   self.assertIn('CREATE ROLE traccar LOGIN',command,name)
   self.assertIn('CREATE DATABASE traccar OWNER traccar',command,name)
   self.assertIn('postgres --single',command,name)
   self.assertIn('both standard identities are absent',command,name)
   self.assertIn('ALTER ROLE traccar NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',command,name)
   self.assertIn('Existing role passwords are intentionally never changed.',command,name)
   self.assertNotIn('ALTER ROLE traccar PASSWORD',command,name)
   environment=database.get('environment',{})
   self.assertEqual(environment.get('POSTGRES_DB'),'traccar',name)
   self.assertEqual(environment.get('POSTGRES_USER'),'traccar',name)
   self.assertEqual(environment.get('POSTGRES_PASSWORD'),'${TRACCAR_DATABASE_PASSWORD:-}',name)
   self.assertEqual(environment.get('TRACCAR_DATABASE_PASSWORD'),'${TRACCAR_DATABASE_PASSWORD:-}',name)
   healthcheck=' '.join(database['healthcheck']['test'])
   self.assertIn('PGPASSWORD=',healthcheck,name);self.assertIn('psql --no-password',healthcheck,name)
   self.assertNotIn('pg_isready',healthcheck,name)
   primary=[service for service_name,service in services.items() if service_name.startswith('postgres')]
   if primary:
    self.assertEqual(len(primary),1,name)
    self.assertNotEqual(primary[0].get('volumes',[]),database.get('volumes',[]),name)
   traccar_volumes=database.get('volumes',[])
   self.assertTrue(any('traccar-postgres' in str(volume) for volume in traccar_volumes),name)
   self.assertNotIn('volumes',bootstrap[0],name)
   for service in services.values():
    for volume in service.get('volumes',[]):
     source=str(volume.get('source','')) if isinstance(volume,dict) else str(volume)
     self.assertFalse(source.endswith(code_extensions),f'{name}: source code cannot be mounted at runtime')
  copies=sorted(path.relative_to(ROOT).as_posix() for path in ROOT.rglob('traccar-bootstrap.cjs') if '.git' not in path.parts)
  self.assertEqual(copies,['scripts/traccar-bootstrap.cjs'])
 def test_shared_database_is_opt_in_for_new_templates_and_legacy_volume_is_preserved(self):
  source=ROOT/'deploy/production/compose.yaml'
  envpath=ROOT/'deploy/production/env.example'
  raw=source.read_text(encoding='utf-8')
  settings=(envpath.read_text(encoding='utf-8'))
  self.assertIn('TRACCAR_DATABASE_MODE=shared',settings)
  self.assertIn('TRACCAR_DATABASE_HOST=postgres-argws-connect-production',settings)
  self.assertIn('TRACCAR_LEGACY_DB_PROFILE=traccar-dedicated',settings)
  services=yaml.safe_load(raw)['services']
  tracker=services['traccar-argws-connect-production']
  legacy=services['traccar-postgres-argws-connect-production']
  setup=services['traccar-db-prepare-argws-connect-production']
  self.assertEqual(legacy['profiles'],['${TRACCAR_LEGACY_DB_PROFILE:-traccar}'])
  self.assertEqual(setup['profiles'],['traccar'])
  self.assertEqual(tracker['depends_on']['traccar-db-prepare-argws-connect-production']['condition'],'service_completed_successfully')
  self.assertIn('${TRACCAR_DATABASE_HOST:-traccar-postgres-argws-connect-production}',tracker['environment']['DATABASE_URL'])
  self.assertNotIn('volumes',setup)
  self.assertTrue(setup['read_only'])
  command=setup['command'];command=command[0] if isinstance(command,list) else command
  self.assertIn('CREATE ROLE traccar LOGIN PASSWORD',command)
  self.assertIn('CREATE DATABASE traccar OWNER traccar',command)
  self.assertIn('TRACCAR_DATABASE_MODE',command)
  self.assertIn('LEGACY_POSTGRES_HOST',command)
  self.assertIn('PRIMARY_POSTGRES_HOST',command)
  self.assertIn('psql --no-password',command)
  assert_bash=subprocess.run(['bash','-n'],input=command.replace('$','
  sync=load=None
  spec=importlib.util.spec_from_file_location('sync_traccar',ROOT/'scripts/sync-traccar-deployments.py');sync=importlib.util.module_from_spec(spec);spec.loader.exec_module(sync)
  command=sync.traccar_postgres_command().replace('$$','$')
  result=subprocess.run(['bash','-n'],input=command,text=True,capture_output=True)
  self.assertEqual(result.returncode,0,result.stderr)
  self.assertIn('postgres --single',command)
  self.assertIn('role "postgres" does not exist',command)
  self.assertIn('role "traccar" does not exist',command)
 def test_named_official_stacks_preserve_container_identity(self):
  for stack in ['production','develop','canonical']:
   text=(ROOT/f'deploy/{stack}/compose.yaml').read_text()
   for service in ['traccar','traccar-postgres','traccar-bootstrap']:
    name=f'{service}-argws-connect-{stack}'
    self.assertIn(f'  {name}:\n    container_name: {name}\n',text)
 def test_root_does_not_ship_a_host_prepare_helper(self):self.assertFalse((ROOT/'prepare-env.sh').exists())
 def test_existing_sync_contracts_still_pass(self):
  for file in ['sync-findhub-deployments.py','sync-operations-deployments.py']:subprocess.run(['python3','scripts/'+file,'--check'],cwd=ROOT,check=True)
if __name__=='__main__':unittest.main()
),text=True,capture_output=True)
  self.assertEqual(assert_bash.returncode,0,assert_bash.stderr)
  self.assertTrue(any('traccar-postgres' in str(mount) for mount in legacy['volumes']))

 def test_existing_env_without_shared_mode_keeps_dedicated_database(self):
  content='TRACCAR_ENABLED=true\\nTRACCAR_MODE=internal\\nTRACCAR_ADMIN_PASSWORD='+('a'*40)+'\\nTRACCAR_DATABASE_PASSWORD='+('b'*40)+'\\nCOMPOSE_PROFILES=traccar\\n'
  result=m.prepare(content)
  env=m.parse(result)
  self.assertEqual(env['TRACCAR_DATABASE_MODE'],'dedicated')
  self.assertEqual(env['TRACCAR_LEGACY_DB_PROFILE'],'traccar')
  self.assertEqual(env['COMPOSE_PROFILES'],'traccar')

 def test_traccar_postgres_recovery_command_is_valid_bash(self):
  sync=load=None
  spec=importlib.util.spec_from_file_location('sync_traccar',ROOT/'scripts/sync-traccar-deployments.py');sync=importlib.util.module_from_spec(spec);spec.loader.exec_module(sync)
  command=sync.traccar_postgres_command().replace('$$','$')
  result=subprocess.run(['bash','-n'],input=command,text=True,capture_output=True)
  self.assertEqual(result.returncode,0,result.stderr)
  self.assertIn('postgres --single',command)
  self.assertIn('role "postgres" does not exist',command)
  self.assertIn('role "traccar" does not exist',command)
 def test_named_official_stacks_preserve_container_identity(self):
  for stack in ['production','develop','canonical']:
   text=(ROOT/f'deploy/{stack}/compose.yaml').read_text()
   for service in ['traccar','traccar-postgres','traccar-bootstrap']:
    name=f'{service}-argws-connect-{stack}'
    self.assertIn(f'  {name}:\n    container_name: {name}\n',text)
 def test_root_does_not_ship_a_host_prepare_helper(self):self.assertFalse((ROOT/'prepare-env.sh').exists())
 def test_existing_sync_contracts_still_pass(self):
  for file in ['sync-findhub-deployments.py','sync-operations-deployments.py']:subprocess.run(['python3','scripts/'+file,'--check'],cwd=ROOT,check=True)
if __name__=='__main__':unittest.main()
