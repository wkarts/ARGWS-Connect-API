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
  inv=json.loads((ROOT/'docs/deployment/traccar-inventory.json').read_text());self.assertEqual(len(inv['apiComposeFiles']),10);self.assertEqual(len(set(inv['apiComposeFiles'])),10);self.assertIn('deploy/canary/compose.yaml',inv['apiComposeFiles']);self.assertEqual(inv['unsupportedComposeFiles'],[])
  for name in inv['apiComposeFiles']:
   text=(ROOT/name).read_text();start=text.index('  # BEGIN OPTIONAL TRACCAR');end=text.index('  # END OPTIONAL TRACCAR')
   block=text[start:end];self.assertNotIn('TRACCAR_PUBLIC_URL',text,name);self.assertNotIn('    ports:',block);self.assertIn('SERVER_STATISTICS: ""',block);self.assertIn('argws-connect-traccar:6.15.3-alpine',block)
   if 'swarm' in name:self.assertIn('replicas: ${TRACCAR_REPLICAS:-0}',block)
   else:self.assertEqual(block.count('profiles: [traccar]'),3)
   before=text[:start];self.assertNotRegex(before,r'depends_on:[^\n]*traccar')
 def test_all_deployments_embed_bootstrap_without_host_source_file(self):
  inventory=json.loads((ROOT/'docs/deployment/traccar-inventory.json').read_text())['apiComposeFiles']
  generated=['deploy/fersoft/develop/compose.yaml','deploy/fersoft/production/compose.yaml']
  files=inventory+generated;self.assertEqual(len(files),12);self.assertEqual(len(set(files)),12)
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
 def test_shared_database_uses_primary_postgres_with_isolated_role(self):
  raw=(ROOT/'deploy/production/compose.yaml').read_text(encoding='utf-8')
  env=(ROOT/'deploy/production/env.example').read_text(encoding='utf-8')
  self.assertIn('TRACCAR_DATABASE_MODE=shared',env)
  self.assertIn('TRACCAR_DATABASE_HOST=postgres-argws-connect-production',env)
  self.assertIn('TRACCAR_LEGACY_DB_PROFILE=traccar-dedicated',env)
  services=yaml.safe_load(raw)['services']
  tracker=services['traccar-argws-connect-production']
  dedicated=services['traccar-postgres-argws-connect-production']
  setup=services['traccar-db-prepare-argws-connect-production']
  self.assertEqual(dedicated['profiles'],['${TRACCAR_LEGACY_DB_PROFILE:-traccar}'])
  self.assertEqual(setup['profiles'],['traccar'])
  self.assertEqual(tracker['depends_on']['traccar-db-prepare-argws-connect-production']['condition'],'service_completed_successfully')
  self.assertIn('${TRACCAR_DATABASE_HOST:-traccar-postgres-argws-connect-production}',tracker['environment']['DATABASE_URL'])
  self.assertNotIn('volumes',setup)
  self.assertTrue(setup['read_only'])
  command=setup['command'];command=command[0] if isinstance(command,list) else command
  self.assertIn('CREATE ROLE traccar LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD',command)
  self.assertIn('do not change its',command)
  self.assertNotIn('ALTER ROLE traccar',command)
  self.assertIn('CREATE DATABASE traccar OWNER traccar',command)
  self.assertIn('PRIMARY_POSTGRES_HOST',command)
  self.assertIn('LEGACY_POSTGRES_HOST',command)
  result=subprocess.run(['bash','-n'],input=command.replace('$$','$'),text=True,capture_output=True)
  self.assertEqual(result.returncode,0,result.stderr)
  self.assertTrue(any('traccar-postgres' in str(item) for item in dedicated['volumes']))

 def test_legacy_traccar_env_preserves_dedicated_database(self):
  values='TRACCAR_ENABLED=true\nTRACCAR_MODE=internal\nTRACCAR_ADMIN_PASSWORD='+('a'*40)+'\nTRACCAR_DATABASE_PASSWORD='+('b'*40)+'\nCOMPOSE_PROFILES=traccar\n'
  configured=m.parse(m.prepare(values))
  self.assertEqual(configured['TRACCAR_DATABASE_MODE'],'dedicated')
  self.assertEqual(configured['TRACCAR_LEGACY_DB_PROFILE'],'traccar')
  self.assertEqual(configured['COMPOSE_PROFILES'],'traccar')

 def test_dedicated_postgres_fallback_is_available_in_every_compose_variant(self):
  inv=json.loads((ROOT/'docs/deployment/traccar-inventory.json').read_text())
  paths=[p for p in inv['apiComposeFiles'] if 'swarm' not in p]
  paths+=['deploy/fersoft/develop/compose.yaml','deploy/fersoft/production/compose.yaml']
  self.assertEqual(len(paths),11)
  for path in paths:
   services=yaml.safe_load((ROOT/path).read_text())['services']
   def find_one(prefix):
    matching=[(n,s) for n,s in services.items() if n.startswith(prefix)]
    self.assertEqual(len(matching),1,(path,prefix))
    return matching[0]
   db_name,db=find_one('traccar-postgres')
   prepare_name,prepare=find_one('traccar-db-prepare')
   self.assertEqual(db['profiles'],['${TRACCAR_LEGACY_DB_PROFILE:-traccar}'],path)
   self.assertEqual(prepare['profiles'],['traccar'],path)
   self.assertEqual(prepare['environment']['TRACCAR_DATABASE_MODE'],'${TRACCAR_DATABASE_MODE:-dedicated}',path)
   self.assertTrue(prepare['read_only'],path)
   self.assertNotIn('volumes',prepare,path)
   self.assertEqual(prepare['restart'],'no',path)
   command=prepare['command']
   command=command[0] if isinstance(command,list) else command
   self.assertIn('elif [ "'+chr(36)*2+'mode" = dedicated ]; then',command,path)
   self.assertIn('LEGACY_POSTGRES_HOST',command,path)
   for forbidden in ('DROP DATABASE','DROP ROLE','ALTER ROLE traccar PASSWORD','rm -rf'):
    self.assertNotIn(forbidden,command,path)
   self.assertTrue(any('traccar-postgres' in str(item) for item in db['volumes']),path)
   trackers=[(n,s) for n,s in services.items() if n.startswith('traccar-') and not n.startswith(('traccar-postgres','traccar-db-prepare','traccar-bootstrap'))]
   self.assertEqual(len(trackers),1,path)
   tracker=trackers[0][1]
   self.assertEqual(tracker['depends_on'][prepare_name]['condition'],'service_completed_successfully',path)
   self.assertIn('${TRACCAR_DATABASE_HOST:-'+db_name+'}',tracker['environment']['DATABASE_URL'],path)

 def test_legacy_dedicated_and_explicit_shared_preserve_credentials(self):
  admin='A'*48;db_password='B'*48
  legacy='# retained\nCUSTOM_SETTING=unchanged\nTRACCAR_ENABLED=true\nTRACCAR_MODE=internal\nTRACCAR_ADMIN_PASSWORD='+admin+'\nTRACCAR_DATABASE_PASSWORD='+db_password+'\nCOMPOSE_PROFILES=operations,traccar\n'
  dedicated=m.prepare(legacy)
  dedicated_values=m.parse(dedicated)
  self.assertEqual(dedicated_values['TRACCAR_DATABASE_MODE'],'dedicated')
  self.assertEqual(dedicated_values['TRACCAR_LEGACY_DB_PROFILE'],'traccar')
  self.assertEqual(dedicated_values['TRACCAR_ADMIN_PASSWORD'],admin)
  self.assertEqual(dedicated_values['TRACCAR_DATABASE_PASSWORD'],db_password)
  self.assertIn('CUSTOM_SETTING=unchanged',dedicated)
  self.assertEqual(m.prepare(dedicated),dedicated)
  explicit_shared=legacy+'TRACCAR_DATABASE_MODE=shared\nTRACCAR_DATABASE_HOST=postgres-custom\nTRACCAR_LEGACY_DB_PROFILE=traccar-dedicated\n'
  shared=m.prepare(explicit_shared)
  shared_values=m.parse(shared)
  self.assertEqual(shared_values['TRACCAR_DATABASE_MODE'],'shared')
  self.assertEqual(shared_values['TRACCAR_DATABASE_HOST'],'postgres-custom')
  self.assertEqual(shared_values['TRACCAR_LEGACY_DB_PROFILE'],'traccar-dedicated')
  self.assertEqual(shared_values['TRACCAR_ADMIN_PASSWORD'],admin)
  self.assertEqual(shared_values['TRACCAR_DATABASE_PASSWORD'],db_password)
  self.assertEqual(m.prepare(shared),shared)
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
