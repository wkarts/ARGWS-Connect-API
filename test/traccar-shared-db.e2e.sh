#!/usr/bin/env bash
# E2E against disposable Docker containers. Nothing touches an installed stack.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
project="traccar-contract-${GITHUB_RUN_ID:-local}-${GITHUB_RUN_ATTEMPT:-1}"
pg="${project}-pg"
traccar="${project}-app"
workspace="$(mktemp -d)"
root_password="$(openssl rand -hex 32)"
db_password="$(openssl rand -hex 32)"
api_password="$(openssl rand -hex 32)"
cleanup() {
  docker rm -f "$traccar" "$pg" >/dev/null 2>&1 || true
  docker network rm "$project" >/dev/null 2>&1 || true
  rm -rf "$workspace"
}
trap cleanup EXIT

docker network create "$project" >/dev/null
docker run -d --name "$pg" --network "$project" --network-alias postgres-test \
  -e POSTGRES_USER=ci_superuser -e POSTGRES_DB=connect_ci \
  -e "POSTGRES_PASSWORD=$root_password" \
  ghcr.io/wkarts/argws-connect-postgres:15 >/dev/null
for attempt in $(seq 1 70); do
  if docker exec "$pg" pg_isready -U ci_superuser -d postgres >/dev/null 2>&1; then break; fi
  if [ "$attempt" -eq 70 ]; then docker logs "$pg"; exit 1; fi
  sleep 2
done

python3 - "$workspace/prepare.sh" <<'PY'
import sys, yaml
from pathlib import Path
services = yaml.safe_load(Path('deploy/production/compose.yaml').read_text())['services']
cmd = services['traccar-db-prepare-argws-connect-production']['command']
cmd = cmd[0] if isinstance(cmd, list) else cmd
Path(sys.argv[1]).write_text(cmd.replace('$$', '$') + '\n')
PY
bash -n "$workspace/prepare.sh"

prepare() {
  docker run --rm --network "$project" \
    -v "$workspace/prepare.sh:/tmp/prepare.sh:ro" \
    -e TRACCAR_DATABASE_MODE=shared \
    -e "TRACCAR_DATABASE_PASSWORD=$db_password" \
    -e "POSTGRES_PASSWORD=$root_password" -e POSTGRES_USERNAME=ci_superuser \
    -e PRIMARY_POSTGRES_HOST=postgres-test \
    -e LEGACY_POSTGRES_HOST=missing-legacy-database \
    --entrypoint /bin/bash ghcr.io/wkarts/argws-connect-postgres:15 /tmp/prepare.sh
}
prepare

database_list="$(docker exec -e "PGPASSWORD=$root_password" "$pg" \
  psql --no-password -X -qAt -U ci_superuser -d postgres \
  -c "SELECT datname FROM pg_database WHERE datname IN ('connect_ci','traccar') ORDER BY 1")"
printf '%s\n' "$database_list" | grep -qx 'connect_ci'
printf '%s\n' "$database_list" | grep -qx 'traccar'
roles="$(docker exec -e "PGPASSWORD=$root_password" "$pg" \
  psql --no-password -X -qAt -U ci_superuser -d postgres \
  -c "SELECT rolsuper::text||','||rolcreatedb::text||','||rolcreaterole::text FROM pg_roles WHERE rolname='traccar'")"
[ "$roles" = "false,false,false" ] || { echo 'Traccar role has elevated permissions' >&2; exit 5; }
docker exec -e "PGPASSWORD=$db_password" "$pg" \
  psql --no-password -X -qAt -h 127.0.0.1 -U traccar -d traccar -c 'SELECT 1' | grep -qx 1

docker run -d --name "$traccar" --network "$project" --network-alias traccar \
  -e CONFIG_USE_ENVIRONMENT_VARIABLES=true \
  -e DATABASE_DRIVER=org.postgresql.Driver \
  -e DATABASE_URL=jdbc:postgresql://postgres-test:5432/traccar \
  -e DATABASE_USER=traccar -e "DATABASE_PASSWORD=$db_password" \
  -e WEB_PORT=8082 -e OSMAND_PORT=5055 \
  -e PROTOCOLS_ENABLE=osmand -e SERVER_STATISTICS="" \
  ghcr.io/wkarts/argws-connect-traccar:6.15.3-alpine >/dev/null

for attempt in $(seq 1 80); do
  if docker exec "$traccar" sh -c \
      "wget -S --spider -T 3 http://127.0.0.1:8082/api/server 2>&1 | grep -Eq 'HTTP/[0-9.]+ (200|401)'"; then
    break
  fi
  if [ "$attempt" -eq 80 ]; then docker logs "$traccar"; exit 1; fi
  sleep 3
done

docker run --rm --network "$project" \
  -v "$PWD/scripts/traccar-bootstrap.cjs:/tmp/bootstrap.cjs:ro" \
  -e TRACCAR_INTERNAL_URL=http://traccar:8082 \
  -e TRACCAR_ADMIN_EMAIL=contract@example.invalid \
  -e "TRACCAR_ADMIN_PASSWORD=$api_password" \
  ghcr.io/wkarts/argws-connect-node:22-bookworm-slim node /tmp/bootstrap.cjs

cat > "$workspace/probe.cjs" <<'NODE'
(async function() {
  const url='http://traccar:8082';
  const email=process.env.TRACCAR_ADMIN_EMAIL;
  const password=process.env.TRACCAR_ADMIN_PASSWORD;
  const auth=await fetch(url+'/api/session',{
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({email,password}).toString()
  });
  if(!auth.ok) throw Error('Login HTTP '+auth.status);
  const cookie=auth.headers.getSetCookie().map(v=>v.split(';')[0]).find(v=>v.startsWith('JSESSIONID='));
  if(!cookie) throw Error('No session cookie after login');
  const headers={Cookie:cookie,Accept:'application/json'};
  const uniqueId='ci-device-'+process.env.GITHUB_RUN_ID+'-'+process.env.GITHUB_RUN_ATTEMPT;
  const created=await fetch(url+'/api/devices',{
    method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({name:'Disposable CI test',uniqueId})
  });
  if(!created.ok) throw Error('Device create HTTP '+created.status);
  const device=await created.json();
  if(!device.id || device.uniqueId!==uniqueId) throw Error('Device persistence failure');
  const listed=await fetch(url+'/api/devices',{headers});
  if(!listed.ok) throw Error('Device list HTTP '+listed.status);
  const devices=await listed.json();
  if(!devices.some(v=>v.id===device.id)) throw Error('Device not returned by database');
  const deleted=await fetch(url+'/api/devices/'+device.id,{method:'DELETE',headers});
  if(!deleted.ok) throw Error('Device delete HTTP '+deleted.status);
  console.log('Traccar shared PostgreSQL: admin session and device CRUD verified.');
})().catch(error=>{console.error(error.message);process.exitCode=1});
NODE

docker run --rm --network "$project" \
  -v "$workspace/probe.cjs:/tmp/probe.cjs:ro" \
  -e GITHUB_RUN_ID="${GITHUB_RUN_ID:-local}" \
  -e GITHUB_RUN_ATTEMPT="${GITHUB_RUN_ATTEMPT:-1}" \
  -e TRACCAR_ADMIN_EMAIL=contract@example.invalid \
  -e "TRACCAR_ADMIN_PASSWORD=$api_password" \
  ghcr.io/wkarts/argws-connect-node:22-bookworm-slim node /tmp/probe.cjs

prepare
echo 'One PostgreSQL server with separate Traccar logical DB, role and CRUD: PASS'
