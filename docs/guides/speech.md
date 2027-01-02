> Atualização: o único runtime suportado para novas implantações é o serviço nativo opcional.
> Para ativação e migração, use [o guia atual](optional-transcription-service.md).
> Instruções antigas de workers/Transformers abaixo são histórico de compatibilidade, não implantação atual.

# Voz, ditado e transcrição

O subsistema de fala usa um **pool local persistente**, compartilhado por ditado e transcrição. A API recebe e controla os trabalhos; um coordenador consome as filas; o reconhecimento roda em outro processo, que mantém o modelo entre trabalhos e pode ser encerrado integralmente em caso de falha. Novos uploads e ditados usam armazenamento privado; a fila transporta somente metadados. Mídias de mensagens mantêm seu bucket de origem.

**Release em validação.** Os exemplos de produção, Fersoft, CloudPanel, Dockge, homologação e da raiz deixam a fala desativada por padrão. O develop principal e o exemplo de canário permitem o ensaio. O `.env` instalado sempre prevalece: atualizar o repositório não altera uma configuração já habilitada. O bloqueio de release existente deve permanecer até a homologação sustentada. Consulte a [matriz da correção](../reviews/speech-correction-2026-10-07.md) e o [procedimento operacional](speech-worker-diagnostics.md).

## Arquitetura e execução durável

A admissão verifica autenticação, disponibilidade e cotas antes de receber um upload. O multipart é gravado em arquivo temporário, com prazo e limite de bytes; não usa `multer.memoryStorage`. Novos ditados e uploads são enviados para um bucket MinIO/S3 dedicado e privado (`SPEECH_S3_BUCKET_NAME`; por padrão, bucket de mídia seguido de `-speech`). Uma política pública preexistente nesse destino impede a gravação, sem ser sobrescrita automaticamente. Áudios de mensagens reutilizam a fonte já persistida no bucket de origem; sua política de acesso permanece a da instalação.

O banco é a autoridade da execução. A criação do job e de sua **outbox** acontece na mesma transação. Um publicador entrega a referência às filas quorum `speech.transcription.v2` e `speech.dictation.v2`, com confirmação e `mandatory`; uma mensagem sem rota não é considerada publicada. A outbox permite retomar após queda da API sem depender de uma chamada HTTP aberta.

Antes de carregar o motor, o worker pede uma execução ao controle da API. Essa execução recebe `generation`, `executionId`, lease e prazo absoluto. Checkpoints, conclusão e falha só são aceitos se pertencerem à execução atual. O resultado é confirmado no SQL antes do ACK da entrega AMQP. Mensagens repetidas de uma geração antiga ou de um job terminal não iniciam reconhecimento.

O pool usa uma conexão AMQP reutilizada e uma reserva exclusiva de residência por slot. Com `SPEECH_GLOBAL_CONCURRENCY=1`, apenas o dono desse slot mantém um motor residente no mesmo broker/vhost/pool. O modelo permanece carregado durante a atividade e é descarregado depois de `SPEECH_MODEL_IDLE_TTL_SECONDS` sem uso. No modo `pool`, o coordenador continua dono do slot ocioso; workers excedentes ficam em espera. A reconexão ou parada libera a reserva.

Instalações com serviços separados `transcription` e `dictation` mantêm seus modos. Esses coordenadores ficam conectados e anunciam disponibilidade com o modelo verificado, mas só disputam residência quando recebem trabalho, com prefetch de uma entrega por consumidor. O dono da residência recebe um aviso interno de demanda e pode ceder depois da janela ativa ou quando ocioso. Essa cessão exige encerramento confirmado do motor, mantém a conexão AMQP e permite que a outra modalidade assuma antes de uma nova tentativa local. Os avisos têm tamanho e validade limitados; a fila exclusiva v2 continua sendo a autoridade da residência. Estar apto a receber trabalho com modelo frio não torna `engineReady` verdadeiro.

A decodificação FFmpeg e a inferência trabalham em janelas de até 30 segundos. O VAD agrupa a atividade dentro de cada janela; não cria uma chamada do modelo para cada pausa curta. A sobreposição é conciliada com o checkpoint. Um áudio longo devolve a vez entre janelas. O escalonador pondera ditado e transcrição em 3:1 e alterna as instâncias entre os trabalhos recebidos na janela limitada de prefetch. Não há preempção no meio de uma inferência nativa.

O heartbeat de controle renova a lease, mas **não equivale a progresso do reconhecimento**. `engineProgressAt` e `processedDurationMs` avançam com trabalho real. O prazo absoluto do job não é prorrogado por heartbeats. Sem duração total conhecida, o progresso é indeterminado; a conclusão vale 100%.

O cancelamento fica registrado no banco. O worker interrompe o grupo de processos do motor, confirma sua morte e só então libera a execução. Perda de lease ou de conexão de controle também encerra o motor. Um processo cuja morte não foi confirmada impede nova inferência naquele coordenador. Cancelar pode deixar a lease visível por alguns segundos; excluir a fonte nesse intervalo retorna `409` para permitir a parada segura.

## Provedores cloud e identidade do modelo

O serviço usa um provedor explicitamente selecionado: OpenAI ou Google Cloud Speech-to-Text. Não há fallback offline nem download de modelos. O áudio é normalizado em janelas PCM limitadas a 30 segundos e enviado ao provedor via HTTPS. A fila e os checkpoints preservam o escopo e a idempotência dos trabalhos existentes. A mudança do provedor/modelo não retoma checkpoints antigos incompatíveis; drene os trabalhos anteriores.

- OpenAI: `SPEECH_PROVIDER=openai`, `SPEECH_MODEL=whisper-1`, `SPEECH_OPENAI_API_KEY` por segredo da instalação. A API aceita multipart `audio/transcriptions`.
- Google: `SPEECH_PROVIDER=google`, `SPEECH_MODEL=latest_long`, credencial service account em `SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON` ou arquivo privado `SPEECH_GOOGLE_SERVICE_ACCOUNT_FILE`. OAuth utiliza endpoint fixo do Google, com token em memória; o áudio usa `speech:recognize` v1. Idioma padrão `SPEECH_GOOGLE_LANGUAGE=pt-BR`.
- `SPEECH_MODEL_REVISION` identifica a configuração; sem preenchimento, usa `cloud:provider:model`. Isso não fixa internamente a revisão do modelo hospedado.
- Ativação é opt-in, pode gerar cobrança e transmite áudio ao fornecedor; verifique consentimento, política de dados e região antes de habilitar. Nenhum áudio de teste é enviado no startup. O status informa configuração/saúde de worker, não comprova reconhecimento real até um trabalho autorizado concluir.

Mantenha a configuração local do host e a reserva do job durável; o serviço tem uma réplica por instalação e limites de CPU/memória. Não copie exemplos sobre segredos existentes. Os antigos endpoints de download retornam estado indisponível, sem baixar arquivos.

## Limites de admissão, armazenamento e execução

| Configuração | Padrão do código | Efeito |
| --- | --- | --- |
| `SPEECH_MAX_PENDING_JOBS` | 50 | Jobs ativos mais reservas de upload por pool |
| `SPEECH_MAX_PENDING_JOBS_PER_INSTANCE` | 5 | Limite por instância; administração sem instância usa escopo global próprio |
| `SPEECH_MAX_UPLOADS` / `SPEECH_MAX_UPLOADS_PER_INSTANCE` | 2 / 1 | Reservas de recepção simultânea no banco |
| `SPEECH_MAX_UPLOAD_BYTES` | 50 MiB | Soma dos bytes reservados para uploads em andamento |
| `TRANSCRIPTION_MAX_AUDIO_BYTES` / `DICTATION_MAX_AUDIO_BYTES` | 25 MiB / 5 MiB | Limite por arquivo |
| `SPEECH_MAX_PENDING_AUDIO_BYTES` / `..._PER_INSTANCE` | 1250 MiB / 125 MiB | Orçamento dos jobs ativos |
| `SPEECH_MAX_PENDING_AUDIO_SECONDS` / `..._PER_INSTANCE` | 180000 / 18000 s | Duração máxima reservada dos trabalhos pendentes |
| `SPEECH_UPLOAD_TIMEOUT_SECONDS` | 60 s | Prazo para receber o multipart |
| `SPEECH_UPLOAD_RESERVATION_SECONDS` | 180 s | Expiração da reserva, incluindo persistência |
| `SPEECH_QUEUE_MAX_JOBS` / `SPEECH_QUEUE_MAX_BYTES` | 50 / 8 MiB | Limites adicionais de cada fila quorum; overflow rejeita publicação |
| `SPEECH_POOL_PREFETCH` | 10 | Janela limitada total, dividida entre os consumidores dos dois modos |
| `SPEECH_DICTATION_WEIGHT` | 3 | Peso do ditado por rodada em relação à transcrição |
| `SPEECH_CHUNK_SECONDS` / `SPEECH_STRIDE_SECONDS` | 30 / 5 s | Janela máxima e sobreposição |
| `SPEECH_LEASE_SECONDS` / `SPEECH_HEARTBEAT_INTERVAL_SECONDS` | 30 / 5 s | Lease e frequência de supervisão |
| `SPEECH_CHUNK_DEADLINE_SECONDS` | 180 s | Prazo absoluto de uma operação no motor |
| `SPEECH_MODEL_WARMUP_TIMEOUT_SECONDS` | 300 s | Limite de carga e reconhecimento inicial; também sujeito ao prazo do job |
| `SPEECH_JOB_DEADLINE_SECONDS` / `DICTATION_JOB_DEADLINE_SECONDS` | 900 / 120 s | Prazo total desde a aceitação do job, incluindo fila |
| `TRANSCRIPTION_MAX_DURATION_SECONDS` / `DICTATION_MAX_DURATION_SECONDS` | 3600 / 60 s | Duração máxima real aceita pelo processamento |
| `SPEECH_MODEL_IDLE_TTL_SECONDS` | 300 s | Descarregamento do motor sem uso |
| `SPEECH_MAX_ATTEMPTS` | 3 | Tentativas automáticas limitadas; geração muda também ao ceder uma janela |
| `SPEECH_SOURCE_CACHE_MAX_BYTES` | 50 MiB | Cache local limitado de fontes comprimidas |

A reserva de duração é conservadora e usa o máximo permitido por job antes de conhecer o áudio. A duração declarada pelo cliente não autoriza exceder o limite real. O corpo JSON/form dos endpoints nativos `/v1/speech` e `/v1/transcriptions` tem limite de 64 KiB; áudio deve usar multipart.

O banco limita o conjunto de uploads entre réplicas da API. Os objetos privados usam nomes gerados pelo servidor. Ditado retém a fonte por cinco minutos (`DICTATION_AUDIO_RETENTION_MINUTES`); uploads de transcrição, por 30 dias (`TRANSCRIPTION_SOURCE_RETENTION_SECONDS`). A limpeza respeita execução/lease e usa consultas paginadas, mantendo resultados. Objetos cuja transferência falhou têm registro de reserva para recuperação. A DLQ tem limite próprio, retenção de um dia e não contém áudio inline. Esses prazos não substituem a política de retenção da instalação.

## API e isolamento de instância

Todos os endpoints usam `apikey`. Os caminhos globais `/v1/speech` e `/v1/transcriptions` exigem a chave administrativa. O prefixo `/v1/speech/instances/{instanceName}` permite a chave da instância correspondente e aplica o escopo às consultas, criações e mutações. Uma instância não acessa nem cancela o job de outra. Download e ativação de modelo continuam administrativos, inclusive quando acessados por um caminho escopado.

Para uploads administrativos associados a uma instância, prefira `X-Speech-Instance-Id`: permite reservar a cota da instância antes de receber o corpo. O campo multipart histórico `instanceId` continua aceito pelo administrador, com revalidação e associação atômica antes de gravar no S3. Uma identidade definida pela rota ou pelo header não pode ser substituída pelo corpo.

| Método e caminho relativo a `/v1/speech` | Resultado |
| --- | --- |
| `GET /live` | Liveness do processo HTTP |
| `GET /health` | Estado de controle, capacidades, modelo, fila e limites |
| `GET /ready?mode=all\|dictation\|transcription` | `200` somente com motor verificado e inferência inicial concluída no modo solicitado; caso contrário `503` |
| `GET /models` | Modelo configurado e estados `not_installed`, `verifying`, `downloading`, `ready`, `failed` ou `unavailable` |
| `POST /models/{modelId}/download` | Provisionamento ou reparo administrativo, corpo opcional `force` |
| `POST /models/{modelId}/activate` | Confirmação do modelo já configurado |
| `POST /dictation` | Multipart no campo `audio`; retorna `202` com identificador |
| `GET /dictation/{jobId}` / `POST /dictation/{jobId}/cancel` | Consulta e cancelamento de ditado |
| `POST /transcriptions` | JSON com `messageId` ou multipart com `audio` |
| `POST /transcriptions/upload` | Alias para multipart |
| `GET /transcriptions?limit=30` | Lista recente; máximo 100 |
| `GET /transcriptions/{jobId}` | Estado e resultado persistidos |
| `POST /transcriptions/{jobId}/cancel` | Cancelamento durável |
| `POST /transcriptions/{jobId}/retry` | Nova tentativa controlada de transcrição elegível |
| `DELETE /transcriptions/{jobId}` | Remove resultado e fonte de upload própria após encerrar execução; preserva mídia de mensagem |

Os endpoints legados de transcrição permanecem. `POST /v1/transcriptions/cleanup` exige `confirm=true`, aceita lote limitado e `cursor`, devolve `hasMore`/`nextCursor` e remove fontes expiradas, preservando resultados. A rotina de retenção continua mesmo quando novas submissões estão desativadas.

A saturação retorna `429` com `Retry-After`; indisponibilidade retorna `503`, também podendo informar espera. Violações de formato/tamanho usam `400`, `413` ou `415`; conflito de execução/modelo usa `409`; fonte expirada, `410`. Reutilize `Idempotency-Key` para a mesma operação lógica. A deduplicação por conteúdo considera escopo, modo, fonte, idioma, modelo, motor e revisão.

`/health` distingue `processAlive`, `brokerConnected`, `modelVerified`, `engineReady`, `acceptingJobs` e `lastSuccessfulInferenceAt`. Um pool frio com arquivos verificados pode aceitar seu primeiro trabalho e carregar o motor dentro do prazo desse job. `/ready` continua falso até o reconhecimento inicial; não use esse endpoint como condição circular que impeça o primeiro upload. A contagem de consumidores sozinha não prova prontidão.

## Manager e compatibilidade

O Manager mostra espera, preparação, carregamento, processamento por trechos, retomada e estado terminal. O polling desacelera quando não há mudança, quando a aba está oculta e conforme `Retry-After`. O ditado respeita o prazo informado pela API e permite nova gravação em falhas finais. Duração processada e heartbeat de supervisão são apresentados sem inventar avanço percentual.

Em **Configurações → Voz**, a disponibilidade de cada modo considera as capacidades
e os sinais de controle, além da prontidão do motor. **Disponível sob demanda**
significa que o coordenador pode receber o áudio e carregar o modelo quando houver
trabalho. Esse estado não afirma que o modelo está residente ou que uma transcrição
já terminou. O botão **Atualizar estado** refaz a consulta; uma falha na consulta não
mantém uma leitura anterior apresentada como atual.

O estado agregado `warming` também pode representar um coordenador frio e ocioso.
Quando as capacidades permitem admissão e não há trabalhos em processamento, o
Manager explica o carregamento sob demanda, sem anunciar uma inicialização em
andamento. Já `busy` indica trabalhos registrados como `processing`; a etapa,
`engineProgressAt`, `controlHeartbeatAt`, `leaseExpiresAt` e `deadlineAt` permitem
avaliar se uma execução está avançando. `createdAt` é a criação do registro e não
muda a cada nova tentativa.

O healthcheck Docker do worker acompanha seu coordenador e a conexão com a fila.
Arquivos do modelo instalados, contêiner saudável e capacidade de admissão são
verificações diferentes de uma inferência concluída. A validação funcional requer
um áudio curto que alcance `completed`, com texto correto e consumo acompanhado;
o ditado deve ser validado separadamente no campo de entrada que o utiliza.

Os contratos e fluxos de envio/recebimento ZAPO, Baileys e Meta Compatible permanecem preservados. A conversão de PTT e o sistema geral de logs/eventos não foram alterados nesta correção. O reconhecimento continua separado do envio de notas de voz. Consulte [Mensagens e mídia](messages.md#áudio-comum-e-nota-de-voz).

A fachada Graph mantém seu parser e payloads existentes. Quando chama o serviço de transcrição, recebe os limites de execução, cotas e fila com metadados; seus novos uploads usam o bucket privado, enquanto mídias de mensagens mantêm a origem; a reserva anterior ao recebimento do multipart aplica-se às rotas nativas de fala. Alterar o parser da fachada Graph ficou fora do escopo por orientação do responsável.

Transcrição automática de toda mensagem recebida e publicação de novos eventos de resultado em Webhooks/flows não fazem parte desta correção. O reconhecimento continua sendo solicitado explicitamente. Falhas criptográficas de sessão WhatsApp exigem investigação própria; esta mudança não apaga nem recria sessões.
