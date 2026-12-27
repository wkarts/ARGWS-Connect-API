#!/usr/bin/env python3
"""Generate the Fersoft deployment contract: Compose, environment and volumes only.

An installed Fersoft stack never needs a helper executable. Service selection is
declared in .env and every runtime bootstrap lives in its image or Compose
entrypoint.
"""
import argparse
import difflib
import importlib.util
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CHANNELS = ('develop', 'production')
FULL_STACK_DEFAULTS = {
    'COMPOSE_PROFILES': 'operations',
    'OPERATIONS_ENABLED': 'true',
    'SQS_ENABLED': 'false',
    'PUSHER_ENABLED': 'false',
    'MYSQL_SERVICE_ENABLED': 'false',
    'TRACCAR_ENABLED': 'false',
    'TRACCAR_MODE': 'disabled',
    'FINDHUB_MIN_TRACKING_INTERVAL_SECONDS': '30',
    'FINDHUB_STORE_POSITION_HISTORY': 'true',
    'SERVER_DISABLE_DOCS': 'false',
    'SERVER_DISABLE_MANAGER': 'false',
    'TRANSCRIPTION_ENABLED': 'false',
    'SPEECH_ENABLED': 'false',
    'DICTATION_ENABLED': 'false',
    'MANAGER_FEATURE_TRANSCRIPTION': 'false',
    'SPEECH_GLOBAL_CONCURRENCY': '1',
    'TRANSCRIPTION_PROVIDER': 'openai',
}

spec = importlib.util.spec_from_file_location('ops', ROOT / 'scripts/prepare-operations-env.py')
ops = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ops)


def suffix(channel):
    return f'fersoft-connect-{channel}'


def source_suffix(channel):
    return f'argws-connect-{channel}'


def replace_identity(value, channel):
    source = source_suffix(channel)
    target = suffix(channel)
    if isinstance(value, str):
        return value.replace(source, target)
    if isinstance(value, list):
        return [replace_identity(item, channel) for item in value]
    if isinstance(value, dict):
        return {replace_identity(key, channel): replace_identity(item, channel) for key, item in value.items()}
    return value


def overrides(channel):
    stack = suffix(channel)
    server = 'https://d.api.connect.fersofterp.com.br' if channel == 'develop' else 'https://api.connect.fersofterp.com.br'
    host = server.split('://', 1)[1]
    database = 'fersoft_connect_develop' if channel == 'develop' else 'fersoft_connect_api'
    values = {
        'COMPOSE_PROJECT_NAME': stack,
        'ARGWS_CONNECT_NETWORK_NAME': f'{stack}-net',
        'ARGWS_CONNECT_API_HOST_PORT': '38082' if channel == 'develop' else '38080',
        'ARGWS_CONNECT_DOCS_PUBLIC_URL': f'{server}/manager/docs',
        'SERVER_NAME': 'fersoft-connect-api-develop' if channel == 'develop' else 'fersoft-connect-api',
        'SERVER_URL': server,
        'WEBSOCKET_ALLOWED_HOSTS': f'127.0.0.1,::1,{host}',
        'DATABASE_CONNECTION_URI': f'postgresql://fersoft_connect:CHANGE_ME_POSTGRES_PASSWORD@postgres-{stack}:5432/{database}?schema=public',
        'DATABASE_CONNECTION_CLIENT_NAME': stack,
        'POSTGRES_DATABASE': database,
        'POSTGRES_USERNAME': 'fersoft_connect',
        'MYSQL_DATABASE': database,
        'MYSQL_USERNAME': 'fersoft_connect',
    }
    values.update(FULL_STACK_DEFAULTS)
    return values


def compose_for(channel):
    compose = replace_identity(
        yaml.safe_load((ROOT / f'deploy/{channel}/compose.yaml').read_text(encoding='utf-8')),
        channel,
    )
    services = compose['services']
    services[f'docs-{suffix(channel)}'].pop('ports', None)
    return yaml.safe_dump(compose, sort_keys=False, allow_unicode=True, width=120)


def environment_for(channel):
    text = (ROOT / f'deploy/{channel}/env.example').read_text(encoding='utf-8')
    text = text.replace(source_suffix(channel), suffix(channel))
    for key, value in overrides(channel).items():
        text = ops.set_value(text, key, value)
    header = (
        '# FERSOFT FULL STACK: um compose, um .env e os volumes existentes.\n'
        '# Servicos opcionais desativados por padrao; ativacao explicita sem excluir dados.\n'
        '# Transcricao e ditado sao opt-in no servico cloud unico; nenhum provider depende deles.\n'
    )
    text = text.replace(
        '# Duas portas locais publicadas: API e Connect|API DOCs. Manager permanece em /manager.',
        '# Uma porta local publicada: API. Manager e DOCs permanecem na API.',
    )
    text = text.replace(
        '# Para habilitar o worker cloud, acrescente `transcription` sem remover os perfis existentes.',
        '# Um servico cloud opcional atende ditado e transcricao com limites de recursos.',
    )
    text = text.replace(
        '# O perfil transcription acompanha o develop quando a transcrição local está ligada.',
        '# Um servico cloud opcional atende ditado e transcricao com limites de recursos.',
    )
    return header + text


def readme():
    return """# Deployments Fersoft

Cada canal contém apenas `compose.yaml` e `env.example`. Preserve o `.env`
instalado, os segredos, os identificadores e todos os volumes.

A transcrição e o ditado agora usam somente `transcription-service-fersoft-connect-<canal>`.
Os workers anteriores não integram mais os manifests, imagens ou dependências novas.
Traccar e transcrição estão disponíveis como módulos opcionais. O Deployer
pode sugerir ambos selecionados, mas cada operador pode desmarcá-los antes
de gerar somente compose.yaml e .env.
O gerenciamento de recursos é feito offline pelo Deployer ao criar ou editar
os arquivos `compose.yaml` e `.env`, sem SSH ou controlador Docker.
A configuração de infraestrutura permanece versionada; a ativação de serviços
não exige nem executa comandos diretamente do Manager.

Nenhum envio/recebimento, áudio, vídeo, PTT, chamada ou provider depende do ASR.

Os Compose iniciam PostgreSQL e operations. MySQL permanece alternativa no perfil mysql.
O Traccar interno, Kafka, ZooKeeper e NATS foram retirados. O Find Hub permanece
independente, com Traccar externo opcional cadastrado explicitamente.

Para habilitar fala, selecione transcription e configure SPEECH_PROVIDER=openai
ou google, SPEECH_MODEL, as credenciais próprias do provedor e as flags de
transcrição/ditado. Nenhum modelo offline é baixado. A ativação pode gerar custo
e transferir áudio ao provedor; deve ser uma decisão explícita do operador.
A fila durável e o bucket privado de fala permanecem separados da mídia pública.

Na atualização, drene/cancele trabalhos ativos, preserve volumes e credenciais.
Nunca use down -v, prune ou exclusão de banco. Desative os containers removidos
somente após confirmar o projeto da stack e preparar rollback. Não copie .env de
exemplo sobre produção. A PR não altera VPS nem executa deploy.

Consulte `docs/guides/optional-transcription-service.md` para a matriz completa,
ativação offline, limites, retirada seletiva dos containers antigos e rollback Git.
"""


def generate():
    files = {Path('deploy/fersoft/README.md'): readme()}
    for channel in CHANNELS:
        folder = Path('deploy/fersoft') / channel
        files[folder / 'compose.yaml'] = '# Generated Fersoft Compose deployment. Do not edit by hand.\n' + compose_for(channel)
        files[folder / 'env.example'] = environment_for(channel)
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    changed = []
    for relative, text in generate().items():
        path = ROOT / relative
        if not path.exists() or path.read_text(encoding='utf-8') != text:
            changed.append(str(relative))
            if not args.check:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding='utf-8')
    if args.check and changed:
        expected = generate()
        for relative in changed:
            target = ROOT / relative
            before = target.read_text(encoding='utf-8') if target.exists() else ''
            lines = list(difflib.unified_diff(before.splitlines(keepends=True), expected[Path(relative)].splitlines(keepends=True),
                                              fromfile=str(relative), tofile=str(relative) + ' (generated)'))
            print(''.join(lines[:80]))
        raise SystemExit('Deploys Fersoft desatualizados: ' + ', '.join(changed))
    print('Deploys Fersoft sincronizados: ' + str(len(changed)))


if __name__ == '__main__':
    main()
