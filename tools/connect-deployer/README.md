# Connect|API Deployer (Rust nativo)

Executável Windows x64 nativo em Rust para preparar e validar uma stack do Connect|API. O `.exe` não contém Node.js, Python, WebView ou download de runtime. Ele usa o mesmo conjunto de ícones PNG do `Connect-FindHub-Auth-Assistant`.

Há dois artefatos complementares, publicados juntos:

- `argws-connect-deployer-win-x64.exe`: CLI atual, preservada sem alteração de fluxo;
- `argws-connect-deployer-gui-win-x64.exe`: interface gráfica nativa Windows, usando o mesmo núcleo Rust validado pela CLI.

A GUI não substitui nem remove a CLI. Ambas preparam e validam os mesmos
arquivos, com as mesmas regras de segurança.

O executável roda na máquina do operador e entrega somente:

- `compose.yaml`
- `.env` com permissao `0600`

O servidor de destino continua precisando apenas de Docker Compose, das imagens GHCR e dos volumes da stack. Nenhum `prepare-env.py`, `prepare-volumes.py`, shell script ou arquivo auxiliar e exigido pelo resultado.

## Uso rapido

Com o binário CLI Windows baixado da pré-release `connect-api-develop` ou de uma release estável:

```powershell
.\argws-connect-deployer-win-x64.exe list
.\argws-connect-deployer-win-x64.exe plan `
  --flavor develop `
  --modules operations
.\argws-connect-deployer-win-x64.exe generate `
  --flavor develop `
  --modules operations `
  --output .\out\argws-connect-develop
.\argws-connect-deployer-win-x64.exe validate `
  --directory ./out/argws-connect-develop
```

Os mesmos comandos funcionam no `index.cjs` apenas para testes de compatibilidade no repositório; ele não é o binário distribuído.

Para operadores que preferem a interface gráfica, abra
`argws-connect-deployer-gui-win-x64.exe`. Escolha o flavor, módulos, pasta de
saída e módulos opcionais; depois use **Preparar stack** e
**Validar pasta**. O modo seguro não substitui arquivos existentes sem marcar
explicitamente a opção de substituição.

`--modules` aceita `operations`, `transcription`, `pusher`, `sqs` e `mysql`. Para base mínima use `--modules none`. A configuração cloud e Traccar externo ficam no .env privado; credenciais próprias nunca são geradas como chave da API. Não há módulos Kafka/NATS/ZooKeeper ou Traccar interno.

## Importar uma stack existente

Para preservar variáveis, comentários e credenciais existentes, passe o `.env` explicitamente. O arquivo importado não é reordenado:

```powershell
.\argws-connect-deployer-win-x64.exe generate `
  --flavor develop `
  --from-env C:\caminho\para\.env `
  --modules operations `
  --output .\out\argws-connect-develop
```

O gerador não rotaciona valores já preenchidos. Ele só cria valores onde encontra vazio ou `CHANGE_ME` e valida incompatibilidades antes de escrever.

## Build e validação do binário

O workflow `.github/workflows/connect-deployer.yml` executa os testes Node de compatibilidade e `cargo test` do núcleo Rust em cada PR. Nos builds de `develop` e nas tags, compila `tools/connect-deployer/native` em `windows-2022` com o SDK nativo e publica somente `argws-connect-deployer-win-x64.exe`. O `build.rs` incorpora os templates de `deploy/` e monta o ICO a partir dos mesmos `icon-16.png`, `icon-32.png`, `icon-48.png` e `icon-128.png` usados pelo Auth Assistant.

Cada build válido de `develop` atualiza a única pré-release móvel `connect-api-develop`, compartilhada com os binários Find Hub; os assets são substituídos com `--clobber`, sem criar uma tag por componente. Uma release `v*` é imutável e recebe o mesmo executável Windows, `SHA256SUMS.txt` e a proveniência junto dos demais assets da Connect|API.
