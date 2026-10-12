# Seleção offline de serviços — Deployer e Traccar

## Contrato de instalação

A Connect|API utiliza **PostgreSQL como banco principal padrão**. MySQL
permanece uma alternativa suportada, selecionável somente quando necessário.
Nenhuma instalação existente troca seu `DATABASE_PROVIDER` automaticamente.

Os exemplos `env.example` e Compose mantêm Kafka/ZooKeeper, NATS, Traccar,
Pusher, SQS e transcrição **desativados** até a escolha do operador.
O Deployer pode sugerir Traccar e transcrição selecionados no assistente
de criação, mas **cada um pode ser desmarcado** antes da geração. A seleção
não altera nenhum serviço Docker durante o processo de criação dos arquivos.

O Deployer JS, CLI Rust e aplicativo Windows produzem somente
`compose.yaml` e `.env`; não executam SSH, `down`, `prune`,
migrações de banco nem instaladores Linux. Ao importar uma instalação,
preservam segredos, volumes, configurações desconhecidas e os bancos.

## Bancos do Traccar

Há dois modos de banco, mantidos no mesmo Compose, mas com ativação
**mutuamente exclusiva para novas instalações**:

- `shared` — recomendado para novas instalações; o Traccar usa um
  **banco lógico independente `traccar` e usuário `traccar`** no
  servidor PostgreSQL que já atende a Connect|API. Um job de preparação
  com psql cria somente o usuário/banco ausentes, verifica a autenticação
  e encerra. Não inicia o servidor `traccar-postgres`.
- `dedicated` — alternativa para instalações que precisam do servidor
  PostgreSQL independente, e modo automático de compatibilidade para
  instalações antigas que não possuem `TRACCAR_DATABASE_MODE`. Preserva
  o volume antigo `volumes/traccar-postgres`, sem alterar senhas.

Para preparar uma instalação nova, o Deployer aceita por exemplo:

```bash
node tools/connect-deployer/index.cjs generate \
  --flavor production --modules operations,traccar,transcription \
  --set TRACCAR_DATABASE_MODE=shared \
  --output ./minha-stack

node tools/connect-deployer/index.cjs generate \
  --flavor production --modules operations,traccar \
  --set TRACCAR_DATABASE_MODE=dedicated \
  --output ./outra-stack
```

O aplicativo Windows apresenta a escolha **Banco PostgreSQL dedicado
do Traccar (compatibilidade)**. Quando não marcada, utiliza o modo
compartilhado, sem impor a seleção do próprio Traccar.

## Segurança do provisionamento

A conta `traccar` não pode receber privilégios de superusuário,
criação de bancos ou criação de usuários. A senha `TRACCAR_DATABASE_PASSWORD`
é distinta de `POSTGRES_PASSWORD` e de `TRACCAR_ADMIN_PASSWORD`.
O administrador `TRACCAR_ADMIN_EMAIL` e sua senha são usados apenas
para autenticação HTTP administrativa do Traccar, não para o PostgreSQL.

O job verifica a criação do usuário e banco e **deve terminar com código zero**
antes de a aplicação Traccar começar. O bootstrap posterior autentica o usuário
administrativo e não deve substituir senhas de um servidor já inicializado.
Conflitos de senha/usuário/banco existente são erros a diagnosticar, não autorização
para executar `DROP`, alterar credenciais ou esvaziar volumes.

Uma instalação com dados no PostgreSQL dedicado **não deve** passar para
`shared` simplesmente editando o `.env`. É necessária uma migração
com backup, restauração, comparação de dados, teste do cadastro de dispositivos
e plano de retorno ao servidor dedicado. A presente PR não migra dados.

## Validação e diagnóstico

A instalação do Traccar está pronta somente após:
1. Banco `traccar` acessível como usuário `traccar`.
2. API HTTP do Traccar saudável.
3. Bootstrap de usuário administrativo concluído.
4. Autenticação e operações de cadastro/consulta de dispositivos funcionais.

Se houver falha, examine os logs de `traccar-db-prepare`,
`traccar` e `traccar-bootstrap` antes de alterar o modo de banco.
Mantenha PostgreSQL da Connect|API e os volumes intocados.

Os canais WhatsApp, Meta, ZAPO, Find Hub nativo e mídias continuam
independentes do Traccar e da transcrição. Desativar estes serviços não
pode bloquear a API ou o recebimento e envio normal de áudio.

## Compatibilidade de ambientes

Todos os Compose canônicos, Develop, Canary, Homologation, Production,
Dockge, CloudPanel e FERSOFT devem continuar oferecendo os serviços
opcionais e perfis corretos. Os exemplos completos ficam leves; a sugestão
de seleção só ocorre dentro do Deployer.

Os exemplos de `.env` e as regras de escolha no Deployer são documentação
operacional, não autorização para sobrescrever `.env` instalado. O
procedimento de atualização deve preservar dados, chaves e imagens já em uso.
