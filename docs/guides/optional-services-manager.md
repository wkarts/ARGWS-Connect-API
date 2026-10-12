# Serviços opcionais no Manager

## Objetivo

Kafka, ZooKeeper, Traccar, NATS, MySQL alternativo e transcrição continuam no produto.
Instalações novas devem manter os perfis pesados desativados por padrão.
Instalações existentes não são desligadas automaticamente pela migration; somente
escolhas explicitamente salvas pelo administrador são persistidas e reconciliadas.

O Manager apresenta configuração desejada, estado real de Docker e verificações de saúde.
Quando o controlador não estiver instalado, os botões ficam indisponíveis e o estado
não é apresentado falsamente como desligado. O MySQL alternativo é apenas leitura:
trocar DATABASE_PROVIDER exige migração administrativa e não é permitido pelo Manager.

## Arquitetura

Manager -> API com autenticação administrativa global -> socket Unix restrito ->
agente no host -> Docker Compose do projeto pré-definido.

A API principal nunca recebe docker.sock. O agente aceita somente ações start/stop
de cinco grupos fixos, sem parâmetros Docker, volumes, credenciais ou comandos arbitrários.
O ZooKeeper é dependência do Kafka legado e é gerenciado junto com ele.
Não existem endpoints de prune, rm, exec ou alteração de arquivos pelo navegador.

## Instalação única no host

O agente precisa de Node.js 20+, Docker Compose v2 e systemd, instalados no host.
Execute uma vez para cada stack, substituindo os caminhos pelos diretórios reais:

```bash
bash scripts/install-service-control-host.sh /caminho/da/stack/argws-connect-develop argws-connect-develop
bash scripts/install-service-control-host.sh /caminho/da/stack/argws-connect-production argws-connect-production
```

O instalador não modifica .env, serviços, bancos nem volumes. Ele cria uma unidade
systemd com projeto fixo e socket local de permissão 0600. O Compose atualizado
monta somente a pasta do socket na API, em modo somente leitura.

```bash
systemctl status connect-service-control-argws-connect-develop.service
systemctl status connect-service-control-argws-connect-production.service
docker compose --env-file .env -f compose.yaml config --quiet
```

Após a instalação inicial, os comandos normais de ativação e desativação partem
do Manager, sem editar manualmente o .env em cada operação.

## Limites e segurança

Traccar precisa de credenciais administrativas previamente provisionadas.
O Manager rejeita a primeira ativação se essas credenciais estiverem ausentes.
A automação inicial de segredos ainda NÃO faz parte desta implementação e será
necessária para eliminar completamente a preparação administrativa inicial.
Nunca gere nova senha sobre um volume Traccar legado sem migração segura.

A transcrição é independente do fluxo de áudio WhatsApp. O agente habilita
os flags do worker opcional no momento de sua ativação sem regravar o .env.
Não interrompa transcrições com jobs pendentes; o backend bloqueia a parada.

Kafka e NATS podem ser desligados sem apagar configurações por instância.
Se houver integrações vinculadas, o administrador recebe aviso e deve confirmar
a suspensão. A mesma regra vale para vínculos persistidos do Traccar.

Somente preferências explicitamente persistidas são reconciliadas após o boot.
O reconciliador executa os grupos de forma serial, sem bloquear a saúde HTTP.
Sem agente de host, as configurações não são gravadas como sucesso.

## Atualizações e rollback

Atualize apenas containers modificados, evitando docker compose down.
O comando administrativo `bash scripts/update-connect-stack.sh DIR_STACK PROJETO [SERVICO]`
faz pull antecipado e recria somente o serviço escolhido, aguardando o
healthcheck, com lock e verificação mínima de espaço em disco. Sem SERVICO,
a ferramenta exige encontrar exatamente uma API no Compose. É uma operação
manual do host, separada do controle de serviços opcionais do Manager.
Não use down -v, system prune nem exclusão de volumes para alternar módulos.
Na primeira ativação, o controlador faz pull apenas de imagens ausentes.
Preserve .env, projetos, bind mounts, credenciais, sessões e bancos de dados.
Não rode atualizações manuais e uma ação do Manager simultaneamente.
Imagens antigas podem ignorar as novas preferências: valide estado real após rollback.

## Validação

```bash
node --test test/service-control-host.test.cjs
npm run build
npm --prefix manager run build
python3 scripts/sync-traccar-deployments.py --check
python3 scripts/sync-fersoft-deployments.py --check
```

Valide também Baileys, Zapo, Meta, Find Hub, serviços de voz, autenticação,
permissões administrativas, migrations PostgreSQL/MySQL e restart da VPS.
A implantação produtiva deve ocorrer somente após testes na develop.
