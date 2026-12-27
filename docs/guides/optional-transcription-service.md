# Serviço único e opcional de transcrição

## Escopo

O serviço transcription-service é único e opcional; conserva os contratos de transcrição assíncrona, ditado, autorização de instância, filas RabbitMQ, fontes privadas e checkpoints. Não intercepta envio/recebimento de áudio/voz/vídeo ou chamadas.

## Implantação

Disponível nos 11 layouts Compose da aplicação. Use perfil `transcription` explicitamente e configure as flags `SPEECH_ENABLED`, `TRANSCRIPTION_ENABLED`, `DICTATION_ENABLED` e `MANAGER_FEATURE_TRANSCRIPTION` conforme necessário. PostgreSQL e demais serviços principais não dependem da transcrição.

Provedor cloud (escolha um):
- OpenAI: SPEECH_PROVIDER=openai, SPEECH_MODEL=whisper-1, SPEECH_OPENAI_API_KEY.
- Google Cloud: SPEECH_PROVIDER=google, SPEECH_MODEL=latest_long, SPEECH_GOOGLE_SERVICE_ACCOUNT_JSON ou SPEECH_GOOGLE_SERVICE_ACCOUNT_FILE; SPEECH_GOOGLE_LANGUAGE=pt-BR.

A chave deve ser fornecida somente por segredo da instalação, nunca por URL, código ou logs. A seleção é explícita, não há fallback nem modelo offline. A transcrição transmite áudio ao provedor escolhido e pode gerar custo. Ative apenas após confirmar a política de tratamento de dados e a autorização dos usuários.

## Normalização sem modificar mídia

Somente uma operação de fala autorizada pode normalizar o áudio. WAV PCM16/float32
mono/16 kHz é lido diretamente em janelas, sem subprocesso FFmpeg nesse caminho.
Outros formatos usam FFmpeg limitado dentro do cgroup. O arquivo de origem, o MIME
público, as chaves, a identificação de mensagem e a intenção áudio/PTT não são alterados.
A sobreposição nunca ultrapassa metade da janela. Silêncio digital exato não executa
inferência, enquanto fala baixa não é descartada como se fosse silêncio.

O ditado ainda utiliza gravação/upload/job. Não há transcrição do microfone em streaming
WebSocket nesta entrega. Janelas menores não equivalem a palavras exibidas durante a fala.

## Retirada segura em instalações existentes

1. Desative novas admissões de fala, mantendo mensagens e os providers operantes.
   Aguarde concluir ou cancele os jobs antigos pelos endpoints existentes. Confira
   pendências e leases; não apague tabelas ou purgue filas para forçar a migração.
2. Identifique os containers pelo projeto Compose e pelo label do serviço. Pare/remova
   **somente** os antigos `transcription-worker*` e `speech-dictation-worker*` daquela
   instalação, depois da drenagem. Nunca remova workers de vídeo, chamadas, mensagens,
   integrações ou outros recursos. Não execute `down -v`, prune global nem remova volumes.
3. Atualize o Compose e migre as variáveis de fala do `.env` preservando segredos,
   redes, volumes e as demais configurações. Provisione o novo modelo e aguarde a
   imagem correspondente estar publicada no mesmo canal; a PR não publica tags.
4. Suba a stack sem o perfil de fala e valide áudio, vídeo, PTT, texto e chamadas.
   Habilite o perfil e faça pedidos explícitos de transcrição. Pare o ASR novamente
   e confirme que apenas pedidos de fala ficam indisponíveis.

Renomear o serviço no YAML não remove containers antigos já em execução. A retirada
operacional é deliberada e seletiva; não foi executada em qualquer VPS por esta PR.
Rollback é feito pela revisão anterior no Git e sua imagem correspondente, após
reconciliar os jobs. Não há uma segunda implementação legada no novo Compose.

## Validação e limites do resultado

A suíte `test/speech-service-deployment.test.py` verifica as dez bases, ausência de
executáveis/depêndencias antigas, exemplos opt-in, isolamento e inicialização desligada.
O CI mantém contratos de mensagens, providers, Manager, banco, storage e cancelamento,
build nativo em AMD64/ARM64 e reconhecimento real com checksum e processo reutilizado.
O teste nativo usa amostra de referência em inglês: não certifica qualidade PT-BR.

Uma transcrição offline necessariamente executa cálculos e ocupa memória. Whisper,
Vosk e sherpa-onnx usam modelos de reconhecimento; retirar APIs externas de IA não
elimina o provedor cloud. Não há promessa de zero hardware, latência zero ou qualidade
igual/superior sem medição. Vosk oferece streaming e modelos compactos, mas precisa
comparação em português; sherpa-onnx depende de um modelo adequado e do runtime ONNX.
O runtime nativo atual foi mantido para não introduzir outro motor sem homologação.

Fontes oficiais para a avaliação técnica:
- https://github.com/ggml-org/whisper.cpp
- https://alphacephei.com/vosk/models
- https://alphacephei.com/vosk/
- https://k2-fsa.github.io/sherpa/onnx/
