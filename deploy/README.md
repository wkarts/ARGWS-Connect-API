# Deploys oficiais — Compose + `.env`

Cada stack é autônoma com apenas três elementos de runtime:

- `compose.yaml` (ou `docker-compose.yml` no CloudPanel);
- `.env` da própria instalação;
- `./volumes/*` já persistidos.

Não há scripts, Python, Shell, bootstrap montado ou outro arquivo obrigatório no
host. Quando uma capacidade precisa de inicialização, ela é declarada como um
service do próprio Compose e executa seu `entrypoint` dentro do container.

## Subir ou atualizar

No diretório da stack, preserve o `.env` existente e execute diretamente pelo
Dockge ou pelo Docker Compose:

```bash
docker compose --env-file .env -f compose.yaml pull
docker compose --env-file .env -f compose.yaml up -d --pull never --remove-orphans
docker compose --env-file .env -f compose.yaml ps
```

Para CloudPanel, troque o arquivo por `docker-compose.yml`. Nunca use
`docker compose down -v`: os dados ficam em `./volumes/*`.

## Serviços e profiles

PostgreSQL, Redis, RabbitMQ e MinIO constituem a infraestrutura base. Operations pode ser selecionado independente; MySQL fica disponível apenas no perfil `mysql`. Pusher e SQS são integrações externas. O Traccar é exclusivamente externo, configurado por origem HTTPS autorizada e token próprio; Find Hub permanece independente. Kafka, ZooKeeper e NATS não fazem parte do pacote.

Transcrição e ditado opcionais: perfil `transcription` e flags SPEECH_ENABLED, TRANSCRIPTION_ENABLED, DICTATION_ENABLED, MANAGER_FEATURE_TRANSCRIPTION; selecionar SPEECH_PROVIDER=openai ou google, SPEECH_MODEL e credencial correspondente. O serviço não baixa modelos, não depende de GPU e não altera a mídia enviada/recebida. Veja [configuração da fala](../docs/guides/optional-transcription-service.md).

### Atualizar instalações antigas

Faça backup e preserve identificação da stack, volumes, usuários, senhas, filas e metadados. Drene trabalhos de fala antigos, pare apenas os containers da tecnologia retirada após verificar o nome do projeto. Não execute `down -v`, `prune` ou purge de imagens/bancos. Os volumes históricos continuam no host e não são recriados nem eliminados pelas migrations. Transfira dados Traccar para servidor externo somente em operação separada e autorizada; configure o novo endereço/token antes de reativar Find Hub. A migration de filtros webhook é aditiva.

## Fersoft

`deploy/fersoft/production/` é a full stack Fersoft: copie apenas seu
`compose.yaml` para a instalação e mantenha o `.env` e `./volumes` atuais. Os
nomes de projeto, containers, rede, portas e referências GHCR permanecem
isolados e preservados.

O Manager e as DOCs integradas continuam na API, em `/manager` e
`/manager/docs`; não exigem um arquivo ou service externo no host.

## Gerador portátil

Para preparar uma instalação sem depender de scripts auxiliares no servidor,
baixe o `argws-connect-deployer-win-x64.exe` (CLI) ou o
`argws-connect-deployer-gui-win-x64.exe` (interface gráfica) da pré-release
`connect-api-develop` ou da release estável. A CLI pode ser executada na
máquina do operador:

```powershell
.\argws-connect-deployer-win-x64.exe plan `
  --flavor develop `
  --modules operations
.\argws-connect-deployer-win-x64.exe generate `
  --flavor develop `
  --modules operations `
  --output .\out\argws-connect-develop
.\argws-connect-deployer-win-x64.exe validate `
  --directory .\out\argws-connect-develop
```

O resultado contém somente `compose.yaml` e `.env`. Parâmetros de Traccar externo e fala cloud são configurados explicitamente em `.env`; o gerador bloqueia reutilização da chave global da API como token de integração. Não envia arquivos via SSH.
