# Armazenamento: inventário, planos de retenção e limpeza manual

## Escopo e integridade

A área **Armazenamento** do Manager opera exclusivamente no bucket S3/MinIO configurado para a aplicação. Apenas objetos cujo caminho começa com \`argws-connect-api/\` podem ser excluídos pela ferramenta. Objetos fora desse prefixo, sessões de WhatsApp, volumes Docker, outros buckets e armazenamento privado de voz **não** entram nessa limpeza.

O inventário por instância usa referências do modelo \`Media\`; objetos sem qualquer referência no banco são inventariados como **órfãos gerenciados**. Um objeto órfão não é necessariamente dispensável para integrações externas; habilite a limpeza automática de órfãos somente após verificar as integrações consumidoras. O limite de varredura de 100.000 objetos bloqueia a exclusão caso a listagem seja truncada.

Atenção: a contagem de uso do bucket e a contagem de mídia gerenciada medem escopos diferentes. As somas de mídia por recurso não devem ser usadas como métrica de todo o bucket quando há objetos externos ou chaves compartilhadas.

## Padrão: status 24 horas

- A política é persistida em \`StorageCleanupPolicy\` (PostgreSQL e MySQL).
- Default: \`enabled=true\`, \`statusRetentionHours=24\`, \`runEveryHours=24\`.
- A execução padrão é horária para aproximar a retenção real de 24 horas (sem aguardar outro dia inteiro). A verificação de agendamento ocorre a cada cinco minutos; a exclusão considera somente o período vencido. Não significa apagar automaticamente mensagens normais, vídeos, imagens e documentos com 24 horas.
- Retenção menor do que 24 horas não é aceita para a rotina automática de status, evitando apagar publicações ainda dentro de sua vida útil.
- Os registros de \`status@broadcast\` usam o mecanismo preexistente de retenção, incluindo a distinção entre status recebido e publicado pelo Manager.
- A política armazena o próximo horário e utiliza um lease no banco para evitar execução paralela entre réplicas do servidor.
- A variável \`STORAGE_CLEANUP_SCHEDULER_ENABLED=false\` desabilita o agendador, sem desativar a API, o envio/recebimento ou o acesso ao MinIO.

## Planos avançados

O operador global pode configurar regras por tipo de mídia: imagens, áudios, vídeos, documentos, stickers, PTV e recursos identificados no banco. Regra de mídia referenciada inicia **desabilitada**. Habilitar remoção automática de mídia referenciada exige assinalar a autorização destrutiva e digitar \`ATIVAR EXCLUSAO AUTOMATICA\` ao salvar.

A remoção automática de objetos sem referências inicia **desabilitada** e tem janela própria (mínimo de 24 horas). O agendador processa lotes limitados; se o inventário for parcial, o MinIO estiver indisponível ou a execução apresentar falhas, os objetos restantes não são removidos às cegas. Nenhum recurso precisa da transcrição para realizar a limpeza.

## Limpeza manual / limpar tudo

1. Selecionar o escopo global ou uma instância, recurso e idade mínima.
2. Clicar em **Simular limpeza**. A prévia mostra quantidade, bytes estimados e uma amostra das candidatas.
3. Para \`status-broadcast\`, digitar \`LIMPAR STATUS\`. Para qualquer recurso avançado ou **Limpar tudo**, digitar \`LIMPAR TUDO\`.
4. O backend revalida instância, tipo, referência e idade antes de cada exclusão. A prévia expira após cinco minutos.
5. O Manager executa lotes de até 100 itens, prepara novas prévias e apresenta progresso. Se o navegador for fechado, reinicie a operação pelos itens restantes.
6. Os resultados de cada lote são registrados em \`StorageCleanupExecution\`, incluindo remoções, bytes, falhas e ignorados; o histórico **não** armazena conteúdo de mensagens, nomes de arquivos, URLs ou credenciais.

**Limpar tudo** afeta todos os objetos no prefixo da aplicação e seus vínculos \`Media\` no escopo selecionado. Na limpeza global, inclui órfãos gerenciados; na limpeza por instância não tenta atribuir órfãos sem referência a uma instância específica. A mídia poderá deixar de estar disponível para mensagens históricas, endpoints REST, Manager, integrações ou URLs externas que a utilizavam. Por isso o fluxo de limpeza total jamais roda automaticamente por padrão.

## Contratos internos do Manager

| Método | Endpoint | Função |
|---|---|---|
| GET | \`/manager-api/v1/storage/overview\` | Inventário global ou por instância |
| GET | \`/manager-api/v1/storage/policy\` | Consultar plano persistido |
| PUT | \`/manager-api/v1/storage/policy\` | Atualizar plano com revisão otimista |
| GET | \`/manager-api/v1/storage/executions\` | Histórico limitado |
| POST | \`/manager-api/v1/storage/cleanup/preview\` | Prévia limitada, sem exclusão |
| POST | \`/manager-api/v1/storage/cleanup\` | Confirmar e executar um lote |

Todos os endpoints exigem autenticação administrativa global existente (header \`apikey\`) e \`Cache-Control: no-store\`. Não há novo endpoint público de exclusão arbitrária. O serviço rejeita recursos desconhecidos, lista truncada, prévias expiradas e operações concorrentes no mesmo processo.

## Deploy e migrações

Executar as novas migrações em \`prisma/postgresql-migrations\` ou \`prisma/mysql-migrations\` usando o processo normal \`db:deploy\` **antes** de habilitar o novo Manager. A limpeza configurável não depende da ativação de um worker de transcrição. Verificar backups e permissões MinIO antes de qualquer exclusão total.

## Diagnóstico operacional de 11/10/2026

A exportação anexada possui 172 registros no período analisado: 123 informativos, 31 de erro, 17 avisos e um manifesto. Há sete tentativas de webhook \`CONNECTION_UPDATE\` falhando com HTTP 500 no mesmo destino; os registros do controller refletem essas tentativas e não são sete problemas adicionais. Houve um erro pontual de Redis e um de SQS no início do processo. Ocorrências de rota de instância com HTTP 404 estavam fora da nova janela de inicialização; sem dados originais de instância e logs dos serviços externos não é possível atribuir causa à v1.3.1. A investigação do receptor HTTP 500 depende dos logs desse destino.

Nunca copiar dados sensíveis ou dump de sessão para observabilidade; preservar redaction no diagnóstico.
