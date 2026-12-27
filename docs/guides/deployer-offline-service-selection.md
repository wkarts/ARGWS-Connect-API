# Seleção offline de serviços — Deployer

O Deployer gera somente Compose e .env localmente, sem SSH nem acesso ao Docker. A infraestrutura essencial usa PostgreSQL; módulos opcionais: operations, mysql, transcription, pusher, sqs. Por padrão, apenas operations é selecionado. Para base mínima, use `--modules none`.

Exemplos:
```sh
node tools/connect-deployer/index.cjs plan --flavor production --modules operations
node tools/connect-deployer/index.cjs generate --flavor develop --modules operations,mysql --output ./stack
node tools/connect-deployer/index.cjs validate --directory ./stack
```

Traccar externo não é um perfil: configure TRACCAR_ENABLED=true, TRACCAR_MODE=external, TRACCAR_URL e TRACCAR_RECEIVER_URL HTTPS, TRACCAR_ALLOWED_ORIGINS e TRACCAR_TOKEN exclusivo. Find Hub permanece funcional sem ele. Não reutilize a chave da API.

A transcrição cloud exige seleção do perfil e credencial do provedor no .env privado. Consulte [fala](speech.md). Não copie valores secretos para logs ou código. Kafka, NATS, ZooKeeper e Traccar interno não são opções do Deployer.

A importação mantém os valores e volumes existentes; se o Compose legado ainda contiver serviços retirados, o gerador rejeita a exportação, em vez de descaracterizar a stack. Prepare um novo Compose com os mesmos paths, network/project e segredos, compare antes de parar qualquer container. Nunca remova volumes, filas ou bancos. 
