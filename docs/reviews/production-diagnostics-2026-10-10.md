# Auditoria de erros da produção — Connect|API v1.3.0 (10/10/2026)

## Recorte e interpretação

A exportação JSONL comprimida recebida contém **1.641 eventos filtrados pelo nível `error`** entre 4 e 10 de outubro. O processo do manifesto declara v1.3.0, iniciado em `2026-10-10T23:43:09Z`. Apenas **60 eventos** da exportação ocorreram depois desse início; **1.581** são históricos de processos anteriores. A exportação não fornece os eventos bem-sucedidos, consumo de CPU/RAM, jobs de transcrição nem logs dos destinos externos.

Os nomes abaixo foram recuperados comparando os identificadores SHA-256 dos componentes com as classes estáticas do projeto. São contagens de **registros**, não incidentes independentes:

| Componente | Total | Após o início atual |
|---|---:|---:|
| PusherController | 956 | 26 |
| WebhookController | 214 | 16 |
| native-webhook | 196 | 16 |
| ChannelStartupService | 69 | 0 |
| RabbitmqController | 63 | 0 |
| Redis | 23 | 1 |
| KafkaController | 22 | 0 |
| unhandledRejection | 30 | 0 |

O arquivo também contém ocorrências históricas de Prisma `P1001` (banco inacessível), `P2024` (pool esgotado) e `P2010` (consulta SQL), além de dois POST `/message/sendText/:instanceName` com HTTP 500. Não é possível deduzir suas causas sem logs originais e métricas dos bancos e serviços naquele instante.

### Webhook de um único destino com HTTP 500

Os **196 eventos `native-webhook`** são tentativas de entrega a **um único destino anonimizável**, todas com resposta HTTP 500, atingindo até dez retentativas. O `WebhookController` também registra o erro de Axios, de modo que a soma simples duplica o mesmo acontecimento. Após o início da v1.3.0, são 16 tentativas para `CONNECTION_UPDATE` e `MESSAGES_DELETE`.

**A resposta 500 foi emitida pelo receptor.** A Connect não pode corrigir seu endpoint sem acesso aos logs do próprio receptor. É necessário conferir autenticação, validação, exceções, formato e limites desse destino. Não desativar eventos nem modificar arbitrariamente `MAX_ATTEMPTS`, jitter, DLQs ou payloads.

## Falhas corrigidas no código da API

- **Pusher:** o limite de 10 KiB só é avaliado quando há assinatura ativa do evento; rejeições assíncronas do `trigger()` recebem tratamento. O QR enviado ao Pusher é uma cópia sem base64, sem alterar a referência compartilhada com os outros canais.
- **Redis:** um só objeto cliente é compartilhado com RedisCache, mesmo após erro. Conexões são coordenadas, rejeições tratadas, e eventual nova tentativa tem backoff limitado, sem filas ou operações extra para os outros providers.
- **Inicialização dos brokers:** as Promises de inicialização de RabbitMQ, NATS, Pusher e Kafka são capturadas; um serviço externo indisponível não deve gerar `unhandledRejection` por falta de `.catch`.
- **Webhook de erro do HTTP:** operação secundária com timeout de 10 segundos e `.catch` para não causar outra rejeição global.
- **Diagnóstico técnico:** os nomes estáticos dos principais adaptadores entram na allowlist; dados pessoais, URLs, conteúdo das mensagens, credenciais e nomes livres continuam excluídos/pseudonimizados.

## Integridade de contratos

Sem mudanças em endpoints, payloads, política de retry do webhook, filas e ACKs, providers Baileys/Zapo/Meta-compatible/REST, áudio, PTT, vídeo, chamadas, banco, Compose, Fersoft, armazenamento ou versão. A transcrição opcional segue sem dependência do processamento de mensagens.

## Verificação após homologação

Repetir os testes de Redis desconectado/reconectado, Pusher com/sem assinatura, QR Code em múltiplos providers, webhook HTTP 200 e 500, eventos em fila, envio de texto/mídia e áudio/transcrição desativada. Capturar export com `error`, `warn`, `http` e `runtime.sample` e os logs do receptor HTTP 500; correlacionar por horário, evitando expor payloads ou credenciais. **O CI não substitui uma execução sustentada na VPS.**
