#!/usr/bin/env bash
# One-time installation of an isolated, allowlisted host-side controller.
# Does not start/stop Connect containers, rewrite .env or touch Docker volumes.
set -Eeuo pipefail

if [[ "$EUID" -ne 0 ]]; then
  echo "Execute como root: sudo bash scripts/install-service-control-host.sh /path/to/stack project-name" >&2
  exit 1
fi
if [[ "$#" -ne 2 ]]; then
  echo "Uso: $0 DIRETORIO_DA_STACK NOME_DO_PROJETO_COMPOSE" >&2
  exit 2
fi
STACK_DIR="$(realpath -e "$1")"
PROJECT="$2"
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]{2,79}$ ]] || { echo 'Nome do projeto inválido' >&2; exit 2; }
[[ "$STACK_DIR" =~ ^[A-Za-z0-9_./-]+$ ]] || { echo 'Diretório da stack inválido' >&2; exit 2; }
[[ -f "$STACK_DIR/compose.yaml" && -f "$STACK_DIR/.env" ]] || { echo 'compose.yaml ou .env não encontrado' >&2; exit 2; }
command -v docker >/dev/null || { echo 'Docker CLI indisponível' >&2; exit 2; }
docker compose version >/dev/null
NODE_BIN="$(command -v node || true)"
[[ -x "$NODE_BIN" ]] || { echo 'Node.js 20+ necessário no host para o agente (não na stack).' >&2; exit 2; }
SOURCE="$(cd "$(dirname "$0")/.." && pwd)/operations-agent/service-control-host.cjs"
[[ -f "$SOURCE" ]] || { echo 'Arquivo do agente ausente.' >&2; exit 2; }

# Fail closed if another project name is configured in the same stack.
ENV_PROJECT="$(sed -n 's/^COMPOSE_PROJECT_NAME=//p' "$STACK_DIR/.env" | tail -n 1 | tr -d '\r"')"
if [[ -n "$ENV_PROJECT" && "$ENV_PROJECT" != "$PROJECT" ]]; then
  echo "Projeto informado difere de COMPOSE_PROJECT_NAME. Nenhum arquivo alterado." >&2
  exit 3
fi
CONTROL_DIR="$STACK_DIR/volumes/service-control"
install -d -m 0700 -o root -g root "$CONTROL_DIR"
install -d -m 0755 /usr/local/lib/connect-service-control
install -m 0644 "$SOURCE" /usr/local/lib/connect-service-control/service-control-host.cjs
UNIT_NAME="connect-service-control-$PROJECT.service"
UNIT_PATH="/etc/systemd/system/$UNIT_NAME"
cat > "$UNIT_PATH" <<UNIT
[Unit]
Description=Connect API restricted optional services ($PROJECT)
Requires=docker.service
After=docker.service

[Service]
Type=simple
User=root
Group=root
WorkingDirectory=$STACK_DIR
Environment=SERVICE_CONTROL_PROJECT=$PROJECT
Environment=SERVICE_CONTROL_COMPOSE_DIR=$STACK_DIR
Environment=SERVICE_CONTROL_SOCKET=$CONTROL_DIR/control.sock
ExecStart=$NODE_BIN /usr/local/lib/connect-service-control/service-control-host.cjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=read-only
ProtectControlGroups=true
ProtectKernelTunables=true
ReadWritePaths=$CONTROL_DIR
RestrictAddressFamilies=AF_UNIX
TimeoutStopSec=130

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 "$UNIT_PATH"
systemctl daemon-reload
systemctl enable --now "$UNIT_NAME"
printf 'Agente %s instalado. Estado: ' "$UNIT_NAME"
systemctl is-active "$UNIT_NAME"
echo 'O .env, as stacks em execução e os volumes não foram alterados.'
