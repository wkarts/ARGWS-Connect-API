# Validação do deployment — ARGWS Connect API

## Contrato canônico

O deployment oficial possui dois ambientes autocontidos: `deploy/production/` e `deploy/homologation/`.

## Porta única

Somente `api` publica porta no host.

- API interna: `8080`;
- produção: `127.0.0.1:38080`;
- homologação: `127.0.0.1:38081`.

Manager, healthcheck, métricas, WebSocket e webhooks usam esse mesmo endpoint.

## Core obrigatório

Sem profiles adicionais, ambas as stacks contêm exatamente:

- API;
- PostgreSQL;
- Redis;
- RabbitMQ;
- MinIO.

## Profiles opcionais

`operations`, `mysql` e `transcription` são perfis opcionais. PostgreSQL é o padrão; MySQL utiliza schema e migrations próprios. Pusher/SQS e Traccar externo não adicionam containers. Kafka, NATS, ZooKeeper e Traccar interno não podem aparecer nas configurações geradas.

## Persistência

Core:

```text
./volumes/instances
./volumes/postgres
./volumes/redis
./volumes/rabbitmq
./volumes/minio
./volumes/logs
./volumes/backups
```

MySQL tem volume opcional próprio; preserve volumes antigos de serviços retirados para rollback. Não executar `down -v`.

Named volumes não pertencem ao contrato canônico.

## Segredos

`env.example` contém placeholders seguros. Em uma instalação, o `.env` é o único
arquivo de configuração e deve ser criado e protegido pelo operador antes do
primeiro `docker compose up`; uma atualização preserva esse arquivo sem rotacionar
segredos.

## Isolamento

Produção e homologação não usam `container_name` fixo e possuem project name, rede, database, cache prefix, RabbitMQ, bucket, porta e diretório físico próprios.

## Domínios

- Produção: `https://api.connect.argws.com.br`
- Homologação: `https://h.api.connect.argws.com.br`

## GHCR

Core e mensageria opcional são consumidos via `ghcr.io/wkarts/*`. O bootstrap inicial foi executado com sucesso. O workflow de sincronização mantém as imagens necessárias espelhadas.

## CI

`deployment-integrity.yml` valida:

- root Compose, CloudPanel, Dockge, produção e homologação;
- core padrão sem profiles;
- ausência de NATS/Kafka/ZooKeeper/Traccar interno em todos os profiles;
- exatamente uma porta publicada e somente pela API;
- target interno `8080`;
- ausência de Manager separado;
- MySQL opcional sem bloquear PostgreSQL;
- imagens exclusivamente GHCR;
- somente bind mounts;
- ausência de `container_name` fixo;
- portas distintas entre produção e homologação;
- paridade de env;
- ausência de auxiliares executáveis no pacote de deployment;
- manifests GHCR do core.
