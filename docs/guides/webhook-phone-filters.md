# Filtro de destinatários por telefone

Cada destino webhook (principal ou adicional) pode receber `phoneNumbers`, lista de até 100 telefones internacionais com DDI/DDD, ou JID individual `@s.whatsapp.net`. O servidor normaliza o número, elimina duplicidades e aplica o filtro antes de transmissão e de log. O filtro não altera outros destinos, nem a configuração global. Sem lista ou com lista vazia, conserva o comportamento legado.

Com lista preenchida, somente eventos de mensagens identificados pelo JID individual do número passam. Grupos, LIDs não comprovados e eventos sem identidade de conversa são ignorados; em lotes, apenas registros compatíveis são transmitidos. Não é necessário reconectar WhatsApp.

Exemplo de atualização intencional do principal (dados fictícios):
```json
{"webhook":{"enabled":true,"url":"https://receptor.example.invalid/webhook","phoneNumbers":["+55 11 99999-0000"],"events":["MESSAGES_UPSERT"]}}
```
A mesma propriedade pode ser especificada em cada elemento de `additionalTargets`. Clientes legados que omitam a propriedade mantêm filtros existentes; para limpar um filtro envie explicitamente `[]`. O Manager oferece campos independentes por destino.
