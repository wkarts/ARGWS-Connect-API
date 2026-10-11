# Tratamento de instância inexistente e atualização de clientes REST

## Problema observado

Após uma exclusão intencional no Manager, integrações externas podem manter o nome
da instância em suas configurações e repetir consultas a
`GET /instance/connectionState/:instanceName` ou envios a
`POST /message/sendText/:instanceName`. A resposta HTTP 404 é correta:
o recurso não existe. Isso **não** é evidência de falha interna nem motivo para
recriar a instância silenciosamente.

## Contrato após a correção

A ordem de proteção em todos os endpoints que já compartilham o conjunto de
guards é: **autenticação → verificação de existência → validação de cadastro →
limite de canal Find Hub**. Nada muda nos caminhos, métodos, contratos de envio,
providers WhatsApp, credenciais ou funcionamento das instâncias existentes.

Uma chamada autorizada para instância inexistente continua retornando HTTP 404,
mantendo os campos atuais e acrescentando o discriminador estável:

```json
{
  "status": 404,
  "error": "Not Found",
  "code": "INSTANCE_NOT_FOUND",
  "response": { "message": ["The ... instance does not exist"] }
}
```

O campo `response.message` é **legado e apenas ilustrativo**; seu conteúdo
completo pode variar. Um cliente não deve fazer parsing de frases para decidir o
tratamento. Use `HTTP 404 + code=INSTANCE_NOT_FOUND`; durante compatibilidade
com releases anteriores, use HTTP 404 nos endpoints por instância somente após
garantir que método, URL e autenticação estejam corretos.

Sem credenciais ou com token revogado, a API mantém respostas 401/403.
**Uma chave de uma instância excluída não permite descobrir a existência de outras
instâncias.** Uma instância existente porém desconectada não deve ser confundida
com ausência e segue seu contrato de estado atual.

## Centro de diagnóstico

Para o HTTP 404 de instância **marcado explicitamente pelo guard**, o diagnóstico
registra `instance.not_found`, nível `info`, categoria `connection`, status
404, método, rota parametrizada e pseudônimo estável da instância. O primeiro
evento de cada operação/instância tem `attempts=1` e seu `traceId`. As
repetições nos 60 segundos seguintes são resumidas após o período, com
`grouped=true` e a quantidade agregada. Erros de outras rotas continuam com
suas classificações anteriores, incluindo 404 não previsto e falhas HTTP 5xx.

O fluxo de erros globais não cria um segundo `runtime.error` nem dispara webhook
global `ERRORS` para este 404 específico. Para os demais erros, os mecanismos
de diagnóstico e webhook permanecem ativos. Nomes reais de instâncias não são
armazenados no histórico técnico; identificadores são pseudonimizados.

## Instruções de integração — Scout e demais clientes

Quando houver instância inexistente:

- Não repetir indefinidamente `GET /instance/connectionState/:instanceName`
  a cada poucos segundos. Marcar a conexão `instance_not_found` ou estado
  equivalente, com orientação para escolher outra instância, remover o vínculo
  ou corrigir a configuração.
- Suspender envio de mensagens para a mesma referência, sem marcar envio como
  sucesso e sem tentar criar outra instância automaticamente.
- Interromper tentativas **até** o operador alterar a configuração ou uma
  sincronização explícita confirmar que a instância voltou a existir.
- Não classificar HTTP 401/403 como instância inexistente: exigir correção da
  chave de acesso. HTTP 429/500/502/503/504 e falhas de rede seguem suas políticas
  de retry com backoff e idempotência.
- Para rastreabilidade, reter `X-Request-Id` e um ID local de tentativa, sem
  persistir API key, texto de mensagens ou dados sensíveis no diagnóstico.
- Não supor que todas as instâncias do Scout estejam desativadas quando uma
  única referência ficar inválida. Suspender somente a integração vinculada.

## Migração e compatibilidade

Nenhuma migration, volume novo ou variável de ambiente é necessária.
Apenas a atualização da imagem da API disponibiliza a resposta com `code`.
O Manager, o sistema de mensagens e a transcrição opcional seguem inalterados.

Validação recomendada:
`node --test test/instance-not-found-diagnostics.test.cjs`,
`npm run test:diagnostics`, regressões de instância, autenticação,
Meta-compatible e Zapo/Baileys.
