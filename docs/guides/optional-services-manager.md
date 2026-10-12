# Serviços e Recursos — política operacional

## Catálogo administrável

O painel oferece exatamente **Traccar, Pusher, SQS, Kafka/ZooKeeper, NATS e Transcrição e ditado**.
PostgreSQL e MySQL são infraestrutura básica: não aparecem no painel e nenhum
endpoint administrativo do controlador permite parar, reiniciar ou excluir seus containers.
Nas instalações Docker Compose completas, os exemplos novos usam
`COMPOSE_PROFILES=operations,mysql` e `MYSQL_SERVICE_ENABLED=true`;
PostgreSQL já inicia como serviço principal. No Compose canônico o perfil padrão é
`mysql`. Isso não altera os `.env` existentes nem realiza migração de dados.
Swarm e instalações que utilizam bancos externos mantêm seu provisionamento próprio.

Traccar, Kafka/ZooKeeper, NATS e transcrição têm containers opcionais;
Pusher e SQS são transportes carregados dentro do processo Node.js, sem
containers adicionais. Configurar/desabilitar Pusher ou SQS não aciona Docker.

## Regras de desativação

Um serviço em uso **não pode ser desativado imediatamente**. O backend verifica
integrações configuradas por instância, uso global, vínculos Traccar e jobs de áudio
em fila/processamento. Pusher e SQS verificam também entregas em andamento.
Se qualquer contagem for positiva, a API responde HTTP 409 e nenhum container
é parado. O campo `confirmImpact` legado não é uma autorização para interromper
integrações ativas. Falhas ao consultar uso impedem o desligamento (fail closed).

O administrador pode escolher **Programar desativação para a próxima inicialização**.
Nesse caso a API grava `pendingDisable=true`, mantém `enabled=true` e não interrompe
o processo atual. No boot seguinte, antes de inicializar transportes e WhatsApp, a
preferência é carregada. O reconciliador confirma a parada e só então grava
`enabled=false` e remove o agendamento. Falhas no agente host deixam o agendamento
pendente para nova tentativa, sem alegar sucesso.

Quando há transcrições duráveis pendentes no momento do boot, a desativação da fala
não é executada; os jobs continuam disponíveis. O agendamento permanece registrado
até uma reinicialização segura posterior. Nenhum envio/recebimento de áudio depende
do transcritor. O administrador pode cancelar um agendamento usando
`enabled=true` com a versão atual.

## Contratos administrativos

- `GET /manager-api/v1/services` retorna somente os seis recursos, incluindo
  `kind`, `usageCount`, `pendingDisable`, `status` e `manageable`.
- `PUT /manager-api/v1/services/:service` recebe versão otimista, `enabled` e
  opcionalmente `deferUntilRestart` para agendar desativação.
- Alterações exigem chave administrativa global. Tokens por instância não podem
  parar recursos globais; sem autorização o backend recusa a operação.
- Alterações de MySQL/PostgreSQL não são aceitas nem no backend nem no agente.
- Configurações e vínculos por instância nunca são excluídos por esse fluxo.

## Agente Docker seguro

A API acessa um único socket Unix, protegido por permissões de arquivo,
sem montar `/var/run/docker.sock` no container. O agente do host usa um projeto
Compose fixo e uma lista estática de serviços autorizados. Ele não aceita
nomes de container, caminhos, comandos, remoções de volumes ou IDs externos
nas requisições do Manager.

Para ativar o controle de containers, é necessária **uma instalação inicial**
do agente no host Docker/systemd. Depois dessa instalação, alternar recursos
no Manager não exige editar manualmente `.env`:

```bash
bash scripts/install-service-control-host.sh /caminho/da/stack/argws-connect-develop argws-connect-develop
bash scripts/install-service-control-host.sh /caminho/da/stack/argws-connect-production argws-connect-production
```

O agente depende de Node.js 20+, Docker Compose v2 e systemd no host. É um
componente privilegiado e deve ser auditado e instalado apenas em hosts confiáveis.
Sem agente instalado, os serviços Docker são apresentados como indisponíveis
para ativação imediata; o agendamento pode permanecer pendente até a instalação.

Traccar interno exige que as credenciais administrativas e do PostgreSQL dedicado
sejam provisionadas previamente. Esse preparo inicial não está automatizado
no Manager; jamais gere segredos novos sobre volumes Traccar existentes.

## Atualizações e rollback

Use `scripts/update-connect-stack.sh` para atualizar seletivamente um serviço
após pull. Nunca execute `down -v`, `prune` ou exclusão de volumes para alternar
módulos. Preserve project name, volumes, sessões, modelos de voz, credenciais
e filas; não sobreponha um update externo a uma alteração do Manager.

Os comandos de sincronização abaixo atuam **apenas nos exemplos versionados**:

```bash
python3 scripts/sync-operations-deployments.py --check
python3 scripts/sync-traccar-deployments.py --check
python3 scripts/sync-fersoft-deployments.py --check
python3 scripts/sync-core-database-env.py --check
node --test test/manager-optional-services.test.cjs test/service-control-host.test.cjs
```

Homologue primeiro Develop, depois Production e demais distribuições (Dockge,
CloudPanel, FERSOFT e Swarm). Para Swarm, o provisionamento dos bancos e a
administração dos containers seguem seus contratos próprios: o agente Compose
não deve tentar administrar uma stack Swarm.
