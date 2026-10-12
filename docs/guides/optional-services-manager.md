# Serviços opcionais — somente Compose + .env

## Objetivo

Kafka/ZooKeeper, Traccar, NATS e transcrição continuam opcionais. Pusher e
SQS são integrados ao runtime da API e não possuem containers próprios.
PostgreSQL é o banco padrão da Connect|API. MySQL permanece uma alternativa
compatível, desativada por padrão no perfil opcional `mysql`. Nenhum dos dois
pode ser parado pelo Manager ou pelo controlador Docker.

## Zero instalação no host Linux

O controlador é um **serviço da própria stack**, definido no `compose.yaml`,
com imagem `ghcr.io/wkarts/argws-connect-service-control` (canais `develop`
e `main`). A imagem já contém Node.js, Docker CLI e o plugin Compose.
Não há systemd, scripts executáveis, bibliotecas, agentes ou binários a
instalar na VPS além do Docker/Compose usados pela stack.

O serviço é ativado inicialmente pelo perfil Compose `control`; uma vez
ativo, o Manager pode ligar e desligar os serviços autorizados e persistir
a preferência no banco **sem novas mudanças no .env**.

Para a configuração inicial inclua no `.env` existente, sem sobrescrevê-lo:

```dotenv
COMPOSE_PROFILES=operations,control
SERVICE_CONTROL_URL=http://service-control:8787
SERVICE_CONTROL_TOKEN=<segredo exclusivo de 32 ou mais caracteres>
SERVICE_CONTROL_STACK_HOST_PATH=/caminho/absoluto/da/stack-no-host
```

Em instalações que não utilizam `operations`, preserve os demais perfis e
acrescente apenas `control` ao valor atual. O diretório absoluto deve ser o
local onde se encontram o `compose.yaml` (ou variante de Compose usada pela
stack) e o `.env`. O mesmo caminho é montado dentro do container para que
os volumes relativos sejam resolvidos corretamente pelo Docker do host.

No Deployer para Windows, marque **Controle Docker** e preencha o novo campo
**Pasta no host Linux** com o caminho absoluto de implantação na VPS.
O aplicativo Win32 gera apenas os dois arquivos, sem tentar instalar
agentes ou executar comandos remotos. Quando utilizar o gerador de linha
de comando no próprio Linux, o caminho de saída absoluto pode ser
resolvido automaticamente.

Use o token aleatório fornecido pelo Deployer ou gere um segredo de alta
entropia; não reutilize a chave pública da API, credenciais WhatsApp ou
o token do Manager. O token nunca é devolvido ao navegador.

**Segurança:** o controlador tem acesso a `/var/run/docker.sock`, que é uma
capacidade equivalente a administração do host. Esse socket existe apenas
no container especializado, não na API, no Manager ou em outros serviços.
O controlador só aceita quatro grupos fixos, exige token e confirma o
projeto Docker antes de cada operação. Não publica portas no host, nem
aceita nomes de containers, imagens, comandos ou caminhos enviados
pelo navegador. Mantenha acesso root/administrador restrito ao host e à
configuração Compose; não exponha a rede interna do controlador.

## Bancos de dados: modo novo e compatibilidade legada

O PostgreSQL da Connect|API é o servidor padrão, sem alteração de migrations.
MySQL é um provedor alternativo, iniciado apenas com o perfil `mysql`
e `DATABASE_PROVIDER=mysql` numa implantação já preparada para esse provedor.
Nunca altere o provedor do banco sem migração explícita de dados.

Em instalações **novas**, o Traccar utiliza o banco lógico `traccar`
e um usuário independente dentro do PostgreSQL principal. O Compose inclui
um job temporário `traccar-db-prepare`, iniciado com o perfil `traccar`,
que cria o banco/usuário se ausentes, valida suas permissões e encerra.
Não há segundo servidor PostgreSQL persistente nesse modo.

```dotenv
TRACCAR_DATABASE_MODE=shared
TRACCAR_DATABASE_HOST=postgres-argws-connect-production
TRACCAR_LEGACY_DB_PROFILE=traccar-dedicated
```

O hostname deve corresponder ao serviço PostgreSQL da distribuição usada.
Develop, FERSOFT e outros projetos possuem nomes específicos nos exemplos.

Instalações antigas sem `TRACCAR_DATABASE_MODE` permanecem
**automaticamente no modo `dedicated`**: preservam o container
`traccar-postgres`, seu volume, role, senha e dados originais.
Não executamos migração automática nem modificamos o volume legado.
Para converter dados existentes a um PostgreSQL compartilhado serão
necessários backup, restauração, auditoria, testes de integridade e rollback
separados da atualização do código.

O Swarm mantém temporariamente o modo dedicado, pois depende de
um contrato próprio de orquestração, não do controlador Docker Compose.

## Manager como configuração principal

Nas instalações novas geradas pelo Deployer, os flags operacionais de
serviços inicialmente desativados podem ser omitidos do `.env`, porque
seus padrões de código já são `false`. O Manager é responsável pelas
mudanças cotidianas e mantém escolhas persistidas com controle de versão.

Para compatibilidade ou diagnóstico, é possível adicionar manualmente
`TRACCAR_ENABLED`, `KAFKA_ENABLED`, `NATS_ENABLED`,
`SQS_ENABLED`, `PUSHER_ENABLED`, `SPEECH_ENABLED` e
`TRANSCRIPTION_ENABLED` ao `.env`. Tais valores se aplicam à
inicialização quando ainda não existe preferência administrativa salva.
Para mudanças em um serviço já administrado, altere a preferência pelo
Manager, em vez de editar o arquivo e criar dois estados divergentes.

Não remova do `.env` instalado valores de conexão, segredos, senhas,
volumes, domínios, tokens ou configurações de banco. O modelo completo de
variáveis permanece no repositório como referência técnica.

## Ciclo de vida

- `GET /manager-api/v1/services` apresenta estado desejado, estado real,
  vínculos e contagem de tarefas pendentes.
- `PUT /manager-api/v1/services/:service` atualiza a preferência global
  com controle de versão e autorização administrativa.
- Desativação imediata é proibida enquanto houver integrações vinculadas,
  tarefas ou mensagens pendentes. Não elimina configurações ou volumes.
- O administrador pode agendar `pendingDisable` para a próxima inicialização.
  O estado atual permanece ativo; no próximo boot o reconciliador verifica
  pré-condições e executa a parada. Jobs persistentes de transcrição não
  são interrompidos; se permanecerem pendentes, o agendamento fica ativo.
- O agendamento pode ser cancelado. Falhas de host deixam o estado como
  pendente ou degradado e não alegam conclusão.

## Implantação sem down geral

Primeiro faça o pull das imagens e suba o controlador junto da stack
com `docker compose --profile control up -d service-control`,
respeitando o nome exato da variante de Compose.
A operação não necessita de outro arquivo no host e não exige que
os serviços Kafka/Traccar/transcrição estejam iniciados.
Depois disso o Manager controla a ativação dos módulos. As escolhas salvas
no banco de dados prevalecem sobre os flags de ativação antigos do `.env`.
O `.env` permanece como fallback para instalações sem uma escolha persistida.

A imagem do controlador precisa estar publicada no GHCR antes de
ativar o perfil `control` em produção. Nunca habilite o controlador
antes de validar a imagem, a rede isolada, a política de acesso
e o caminho do projeto Docker.

Não use `docker compose down -v`, `prune` ou exclusão de volumes
para alternar serviços. Preserve os identificadores de projeto,
bancos, arquivos, filas, mídia, sessões e tokens da instalação.

## Distribuições e validações

São suportados os Compose de Develop, Production, Homologation, Dockge,
CloudPanel, Canonical e FERSOFT. As variantes Swarm exigem controlador
específico para Docker Services e não recebem o agente Compose.

```bash
node --test test/service-control-host.test.cjs
node --test test/manager-optional-services.test.cjs
python3 scripts/sync-operations-deployments.py --check
python3 scripts/sync-fersoft-deployments.py --check
python3 scripts/sync-core-database-env.py --check
```

Os comandos de sincronização acima são ferramentas do repositório/CI,
**não** requisitos de instalação na VPS. O Deployer continua entregando
somente `compose.yaml` e `.env`.
