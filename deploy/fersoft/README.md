# Deployments Fersoft

Cada canal contém apenas `compose.yaml` e `env.example`. Preserve o `.env`
instalado, os segredos, os identificadores e todos os volumes.

A transcrição e o ditado agora usam somente `transcription-service-fersoft-connect-<canal>`.
Os workers anteriores não integram mais os manifests, imagens ou dependências novas.
Traccar e transcrição estão disponíveis como módulos opcionais. O Deployer
pode sugerir ambos selecionados, mas cada operador pode desmarcá-los antes
de gerar somente compose.yaml e .env.
O gerenciamento de recursos é feito offline pelo Deployer ao criar ou editar
os arquivos `compose.yaml` e `.env`, sem SSH ou controlador Docker.
A configuração de infraestrutura permanece versionada; a ativação de serviços
não exige nem executa comandos diretamente do Manager.

Nenhum envio/recebimento, áudio, vídeo, PTT, chamada ou provider depende do ASR.

Os Compose iniciam PostgreSQL e operations. MySQL permanece alternativa no perfil mysql.
O Traccar interno, Kafka, ZooKeeper e NATS foram retirados. O Find Hub permanece
independente, com Traccar externo opcional cadastrado explicitamente.

Para habilitar fala, selecione transcription e configure SPEECH_PROVIDER=openai
ou google, SPEECH_MODEL, as credenciais próprias do provedor e as flags de
transcrição/ditado. Nenhum modelo offline é baixado. A ativação pode gerar custo
e transferir áudio ao provedor; deve ser uma decisão explícita do operador.
A fila durável e o bucket privado de fala permanecem separados da mídia pública.

Na atualização, drene/cancele trabalhos ativos, preserve volumes e credenciais.
Nunca use down -v, prune ou exclusão de banco. Desative os containers removidos
somente após confirmar o projeto da stack e preparar rollback. Não copie .env de
exemplo sobre produção. A PR não altera VPS nem executa deploy.

Consulte `docs/guides/optional-transcription-service.md` para a matriz completa,
ativação offline, limites, retirada seletiva dos containers antigos e rollback Git.
