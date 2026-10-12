#!/usr/bin/env bash
# Update exactly one Connect|API Compose service with a pre-pull and health check.
# No down, no prune, no volume removal. Repeat for additional services if needed.
set -Eeuo pipefail
if (( $# < 2 || $# > 3 )); then
  echo "Uso: $0 DIR_STACK PROJETO [SERVICO]" >&2
  exit 2
fi
stack="$(realpath -e "$1")"
project="$2"
requested="${3:-}"
[[ "$project" =~ ^[a-z0-9][a-z0-9_-]{2,79}$ ]] || exit 2
[[ -f "$stack/compose.yaml" && -f "$stack/.env" ]] || exit 2
command -v docker >/dev/null
command -v python3 >/dev/null
command -v flock >/dev/null
export COMPOSE_PROFILES=''
cd "$stack"
compose() { docker compose --project-name "$project" --env-file .env -f compose.yaml "$@"; }
identity="$(compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin).get("name",""))')"
[[ "$identity" == "$project" ]] || { echo "Identidade Compose incorreta." >&2; exit 3; }
allowed="$(compose config --services)"
if [[ -z "$requested" ]]; then
  requested="$(printf '%s\n' "$allowed" | grep -E '^api($|-)' || true)"
  [[ "$(printf '%s\n' "$requested" | wc -l)" == 1 && -n "$requested" ]] || {
    echo "API não identificada unicamente. Informe o serviço." >&2
    exit 3
  }
fi
[[ "$requested" =~ ^[a-z][a-z0-9_-]{1,100}$ ]] || exit 2
printf '%s\n' "$allowed" | grep -Fxq "$requested" || { echo "Serviço não permitido." >&2; exit 3; }
exec 9>"$stack/.connect-update-$project.lock"
flock -n 9 || { echo "Outro update deste projeto está em andamento." >&2; exit 75; }
free="$(df -Pk "$stack" | awk 'NR==2 {print $4}')"
min="${CONNECT_DEPLOY_MIN_FREE_KB:-1048576}"
[[ "$min" =~ ^[0-9]{1,12}$ ]] || exit 3
(( free >= min )) || { echo "Espaço em disco insuficiente." >&2; exit 75; }
echo "Pull antecipado: $project / $requested"
compose pull "$requested"
echo "Subindo apenas $requested; dependências existentes serão preservadas."
compose up -d --no-deps --pull never "$requested"
elapsed=0
max="${CONNECT_DEPLOY_READY_SECONDS:-180}"
[[ "$max" =~ ^[0-9]{1,5}$ ]] || exit 3
while (( elapsed < max )); do
  id="$(compose ps -q "$requested" || true)"
  if [[ -n "$id" ]]; then
    running="$(docker inspect --format '{{.State.Running}}' "$id" 2>/dev/null || true)"
    health="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || true)"
    if [[ "$running" == true && ( "$health" == healthy || "$health" == none ) ]]; then
      echo "Atualizado e saudável: $requested"
      exit 0
    fi
    if [[ "$health" == unhealthy || "$running" == false ]]; then break; fi
  fi
  sleep 2
  ((elapsed+=2))
done
echo "Update não atingiu estado saudável; dependências e dados não foram removidos." >&2
exit 1
