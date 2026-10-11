# Diagnóstico e armazenamento: limpeza manual, paginação e retenção

## Escopos separados

O **Centro de diagnóstico** utiliza arquivos JSONL privados da instalação, dentro do volume de instâncias. A ação manual de limpeza atua **somente** nesses eventos técnicos. Não acessa mídia do MinIO, mensagens, sessões, filas RabbitMQ, logs Docker de outros containers, configurações nem usuários.

O **Armazenamento** possui histórico persistido no banco em `StorageCleanupExecution`. Essa auditoria **não** é apagada quando o operador limpa os logs técnicos. O histórico de execuções é consultável nas últimas 24 horas com até 200 entradas por página, paginação no servidor e uma janela de tempo fixa entre páginas.

## Limpeza manual do diagnóstico

1. Em Centro de diagnóstico > Limpeza manual, escolher **Limpar tudo** ou **Registros anteriores a X dias** (1 a 30).
2. Fazer uma prévia; a API calcula os segmentos e eventos elegíveis sem excluir nada e devolve token único com validade de 2 minutos.
3. Fazer download do diagnóstico se precisar conservar os registros.
4. Digitar literalmente **LIMPAR LOGS** e confirmar; a API valida escopo, token, prazo e sessão administrativa global.
5. O armazenamento JSONL remove segmentos antigos ou reescreve segmentos mistos, preservando os eventos recentes. A substituição ocorre por escrita temporária seguida de `rename` atômico e header de recuperação. Downloads ativos mantêm seus segmentos protegidos até terminarem; nesse caso o resultado é parcial e o operador pode tentar outra vez.
6. Um registro sanitizado `diagnostics.cleanup` documenta a operação (modo, dias, quantidade e bytes removidos), sem conteúdo de conversa, identificadores privados ou nome de arquivo.

**Retenção automática preservada:** `retentionDays` (1–30) e `maxDiskMB` (32–512) continuam armazenados em `settings.json` e a rotação por idade/tamanho permanece idêntica. Limpeza manual não reinicia o contador de eventos descartados.

Endpoints administrativos internos da instalação: `POST /diagnostics/cleanup/preview` e `POST /diagnostics/cleanup/execute`. Ambos exigem `apikey` global por comparação em tempo constante. O endpoint de execução não aceita nomes de arquivos, caminhos ou critérios livres.

## Página de execuções de armazenamento

`GET /manager-api/v1/storage/executions?page=1&limit=100` retorna `items,total,page,pageSize,totalPages,from,until`. A propriedade `until` deve ser reutilizada nas páginas seguintes e a API retorna somente os eventos criados nas 24 horas anteriores. Tamanhos de página: 25, 50, 100, 200. A leitura usa paginação SQL, contagem e índices existentes e não acessa MinIO.

Cada limpeza de mídia confirmada registra `storage.cleanup` na trilha do diagnóstico com contadores agregados, sem nomes de arquivos e sem conteúdo de mensagens.

## Estabilidade identificada em 11/10/2026

No recorte com 475 HTTP, 101 requisições demoraram mais de 10 segundos (pico 54,8s). Na segunda stack o pico foi 5,6s. Atraso de event loop acima de 1s aparece como aviso técnico; HTTP >=5s também, mantendo códigos HTTP 200 como status de transporte. O sanitizador continua ocultando os parâmetros desconhecidos de rotas.

Eventos WebSocket e RabbitMQ de sucesso deixam de emitir dezenas de linhas `[OBJECT REDACTED]`: os volumes são agregados por transportador em registros técnicos `transport.dispatch`, aproximadamente a cada minuto quando o log detalhado está habilitado. Erros reais continuam gerando registros de erro.

Os logs de produção exibem alerta Redis `vm.overcommit_memory`; isso exige verificação e ajuste **no host** pelo administrador, não dentro do Compose (e sem reiniciar/apagar volumes automaticamente). Há expiração de heartbeat Kafka e avisos ZooKeeper ao iniciar; não há prova de corrupção de filas. Consultas externas Find Hub chegaram a 30–38s; conferir limites, concorrência, rede e integridade das respostas no ambiente de origem.

**Importante:** essas medidas melhoram observabilidade e reduzem escrita redundante; não constituem prova de resolução da latência de providers externos sem novo diagnóstico pós-release.
