# Serviços opcionais — somente Compose + .env

## Objetivo

Infraestrutura base com PostgreSQL e serviços essenciais. Operations, MySQL, transcrição cloud, Pusher e SQS são opcionais, selecionados por configuração. O Traccar interno e os brokers Kafka/NATS/ZooKeeper foram retirados; Find Hub pode usar um Traccar externo sem modificar os outros serviços.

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

## Banco de dados

PostgreSQL é o padrão. MySQL permanece alternativa compatível com seus próprios schemas e migrations; selecionar o perfil mysql não migra dados ou converte o banco existente. Não criar ou remover volumes durante a atualização. O banco do Traccar externo é administrado fora desta stack.

## Manager como configuração principal

Nas instalações novas geradas pelo Deployer, os flags operacionais de
serviços inicialmente desativados podem ser omitidos do `.env`, porque
seus padrões de código já são `false`. O Manager é responsável pelas
mudanças cotidianas e mantém escolhas persistidas com controle de versão.

Para compatibilidade ou diagnóstico, é possível adicionar manualmente
`TRACCAR_ENABLED` (externo),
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
a transcrição ou integrações externas estejam habilitadas.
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
