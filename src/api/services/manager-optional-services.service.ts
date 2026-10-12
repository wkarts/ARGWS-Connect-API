import { EventManager } from '@api/integrations/event/event.manager';
import { PrismaRepository } from '@api/repository/repository.service';
import { TranscriptionService } from '@api/services/transcription.service';

import {
  AgentServiceState,
  OPTIONAL_SERVICE_IDS,
  OptionalServiceId,
  serviceControlClient,
  ServiceControlUnavailable,
} from './service-control-client';

export class OptionalServicesError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'OptionalServicesError';
  }
}

const CATALOG: Record<OptionalServiceId, { title: string; description: string; changeable: boolean }> = {
  kafka: { title: 'Kafka e ZooKeeper', description: 'Transporte opcional de eventos por tópicos.', changeable: true },
  traccar: { title: 'Traccar', description: 'Rastreamento adicional e administração de frotas.', changeable: true },
  nats: { title: 'NATS', description: 'Transporte opcional de eventos NATS.', changeable: true },
  transcription: {
    title: 'Transcrição e ditado',
    description: 'Reconhecimento de fala isolado dos provedores.',
    changeable: true,
  },
  mysql: {
    title: 'MySQL alternativo',
    description: 'Banco alternativo: a seleção de provider exige migração administrada.',
    changeable: false,
  },
};

const ENV_FLAGS: Record<OptionalServiceId, string> = {
  kafka: 'KAFKA_ENABLED',
  traccar: 'TRACCAR_ENABLED',
  nats: 'NATS_ENABLED',
  transcription: 'SPEECH_ENABLED',
  mysql: 'MYSQL_SERVICE_ENABLED',
};
type Setting = { service: OptionalServiceId; enabled: boolean; version: number };
type Listing = {
  id: OptionalServiceId;
  title: string;
  description: string;
  configured: boolean;
  enabled: boolean;
  version: number;
  manageable: boolean;
  status: 'active' | 'inactive' | 'degraded' | 'unmanaged';
  healthy: boolean | null;
  components: AgentServiceState['components'];
  warnings: string[];
};

function envEnabled(id: OptionalServiceId): boolean {
  const value = process.env[ENV_FLAGS[id]];
  if (id === 'transcription') return [value, process.env.TRANSCRIPTION_ENABLED].some((item) => item === 'true');
  return value === 'true';
}

export class ManagerOptionalServicesService {
  private readonly inFlight = new Set<string>();
  constructor(
    private readonly prisma: PrismaRepository,
    private readonly events: EventManager,
    private readonly speech: TranscriptionService,
  ) {}

  /** Reconcile only explicit policies after a full host/stack reboot. Legacy
   * installations without a saved policy retain the previously selected profiles.
   * Operations are serialized so JVM services never cold-start together here. */
  public async reconcile(): Promise<void> {
    const rows: Setting[] = await this.delegate.findMany();
    for (const row of rows) {
      if (!CATALOG[row.service]?.changeable || this.inFlight.has(row.service)) continue;
      if (row.service === 'transcription' && !row.enabled && (await this.usage(row.service)) > 0) continue;
      this.inFlight.add(row.service);
      try {
        const actual = await serviceControlClient.status(row.service);
        if (actual.active !== Boolean(row.enabled) || (row.enabled && !actual.healthy)) {
          await serviceControlClient.transition(row.service, row.enabled ? 'start' : 'stop');
        }
      } catch {
        // An offline host agent must never turn an API restart into a failure.
      } finally {
        this.inFlight.delete(row.service);
      }
    }
  }

  private get delegate(): any {
    return (this.prisma as any).managerOptionalServiceSetting;
  }

  /** Preserve legacy installed .env when no persisted administrator choice exists. */
  public async restore(): Promise<void> {
    const rows: Setting[] = await this.delegate.findMany();
    for (const row of rows) {
      if (!(OPTIONAL_SERVICE_IDS as readonly string[]).includes(row.service)) continue;
      this.applyLocal(row.service, Boolean(row.enabled));
    }
  }

  private applyLocal(id: OptionalServiceId, enabled: boolean) {
    if (id === 'kafka') this.events.kafka.status = enabled;
    if (id === 'nats') this.events.nats.status = enabled;
    if (id === 'traccar') {
      process.env.TRACCAR_ENABLED = String(enabled);
      process.env.TRACCAR_MODE = enabled ? 'internal' : 'disabled';
    }
    if (id === 'transcription') {
      process.env.SPEECH_ENABLED = String(enabled);
      process.env.TRANSCRIPTION_ENABLED = String(enabled);
    }
    // Never switch DATABASE_PROVIDER at runtime.
  }

  private async emitLocalState(id: OptionalServiceId, enabled: boolean) {
    this.applyLocal(id, enabled);
    if (id === 'kafka') {
      if (enabled) await this.events.kafka.init();
      else await this.events.kafka.disable();
    } else if (id === 'nats') {
      if (enabled) await this.events.nats.init();
      else {
        const connection = this.events.nats.natsClient;
        this.events.nats.natsClient = null;
        if (connection) await connection.drain().catch(() => undefined);
      }
    } else if (id === 'transcription') {
      if (enabled) await this.speech.init();
      else await this.speech.shutdown();
    }
  }

  private async usage(id: OptionalServiceId): Promise<number> {
    if (id === 'kafka' || id === 'nats') {
      return (this.prisma as any)[id].count({ where: { enabled: true } });
    }
    if (id === 'traccar') return (this.prisma as any).findHubTraccarBinding.count();
    if (id === 'transcription')
      return (this.prisma as any).transcriptionJob.count({
        where: { status: { in: ['queued', 'processing'] } },
      });
    return 0;
  }

  public async featureFlags(): Promise<Record<string, boolean>> {
    const rows: Setting[] = await this.delegate.findMany();
    const overrides = new Map(rows.map((row) => [row.service, Boolean(row.enabled)]));
    return Object.fromEntries(
      ['kafka', 'nats', 'traccar', 'transcription'].map((id) => [
        id,
        id === 'traccar' && process.env.TRACCAR_MODE === 'external'
          ? false
          : overrides.has(id as OptionalServiceId)
            ? overrides.get(id as OptionalServiceId)!
            : envEnabled(id as OptionalServiceId),
      ]),
    );
  }

  public async listing(): Promise<Listing[]> {
    const rows: Setting[] = await this.delegate.findMany();
    const stored = new Map(rows.map((row) => [row.service, row]));
    return Promise.all(
      OPTIONAL_SERVICE_IDS.map(async (id): Promise<Listing> => {
        const policy = stored.get(id);
        let actual: AgentServiceState | null = null;
        try {
          actual = await serviceControlClient.status(id);
        } catch {
          /* Fail closed: unavailable is not equivalent to disabled. */
        }
        const enabled = policy ? Boolean(policy.enabled) : envEnabled(id);
        const warnings: string[] = [];
        if (!actual) warnings.push('Controlador do host indisponível; nenhuma alteração no Docker será executada.');
        else if (actual.active !== enabled) warnings.push('Estado do Docker diferente da configuração desejada.');
        if (id === 'mysql') warnings.push('Mudança do banco exige procedimento específico de migração.');
        return {
          id,
          title: CATALOG[id].title,
          description: CATALOG[id].description,
          configured: Boolean(policy),
          enabled,
          version: policy?.version || 1,
          manageable:
            CATALOG[id].changeable && Boolean(actual) && !(id === 'traccar' && process.env.TRACCAR_MODE === 'external'),
          status: !actual ? 'unmanaged' : !actual.active ? 'inactive' : actual.healthy ? 'active' : 'degraded',
          healthy: actual ? actual.healthy : null,
          components: actual?.components || [],
          warnings,
        };
      }),
    );
  }

  public async save(input: {
    service: string;
    enabled: unknown;
    version: unknown;
    confirmImpact?: unknown;
  }): Promise<Listing> {
    if (!(OPTIONAL_SERVICE_IDS as readonly string[]).includes(input.service))
      throw new OptionalServicesError('Serviço desconhecido.', 404);
    const id = input.service as OptionalServiceId;
    if (!CATALOG[id].changeable) throw new OptionalServicesError('Alteração exige migração administrada.', 409);
    if (id === 'traccar' && process.env.TRACCAR_MODE === 'external')
      throw new OptionalServicesError('O Traccar externo é gerenciado pela configuração existente da integração.', 409);
    if (
      typeof input.enabled !== 'boolean' ||
      typeof input.version !== 'number' ||
      !Number.isInteger(input.version) ||
      input.version < 1
    )
      throw new OptionalServicesError('Estado ou versão inválidos.');
    if (this.inFlight.has(id)) throw new OptionalServicesError('Operação já em andamento.', 409);
    this.inFlight.add(id);
    try {
      const row: Setting | null = await this.delegate.findUnique({ where: { service: id } });
      const prior = row ? Boolean(row.enabled) : envEnabled(id);
      const version = row?.version || 1;
      if (version !== input.version) throw new OptionalServicesError('Estado desatualizado. Recarregue.', 409);
      // Confirm effect on configured instances; speech in-flight jobs are never discarded.
      if (!input.enabled) {
        const consumers = await this.usage(id);
        if (id === 'transcription' && consumers > 0)
          throw new OptionalServicesError(
            'Existem jobs de áudio pendentes. Aguarde drenagem ou cancele pelos contratos existentes.',
            409,
          );
        if (consumers > 0 && input.confirmImpact !== true)
          throw new OptionalServicesError(
            'Há integrações vinculadas. Confirme a suspensão sem exclusão de dados.',
            409,
          );
      }
      if (id === 'traccar' && input.enabled) {
        if (!process.env.TRACCAR_ADMIN_PASSWORD || !process.env.TRACCAR_DATABASE_PASSWORD)
          throw new OptionalServicesError('Prepare os segredos do Traccar antes da primeira ativação.', 409);
      }

      let observed: AgentServiceState;
      try {
        observed = await serviceControlClient.status(id);
      } catch {
        throw new OptionalServicesError('Controlador seguro do host indisponível.', 503);
      }

      const desired = input.enabled;
      if (prior === desired && observed.active === desired && (!desired || observed.healthy)) {
        return (await this.listing()).find((entry) => entry.id === id)!;
      }
      // Stop admissions and drain broker publishers before stopping containers.
      // Failures preserve the previous configured state.
      if (!desired) {
        try {
          await this.emitLocalState(id, false);
        } catch {
          await this.emitLocalState(id, prior).catch(() => undefined);
          throw new OptionalServicesError('Não foi possível drenar o transporte antes da parada.', 503);
        }
      }
      if (observed.active !== desired || (desired && !observed.healthy)) {
        try {
          observed = await serviceControlClient.transition(id, desired ? 'start' : 'stop');
        } catch {
          if (!desired) await this.emitLocalState(id, prior).catch(() => undefined);
          throw new OptionalServicesError(
            'Não foi possível alterar os containers. Nenhuma preferência foi gravada.',
            503,
          );
        }
      }
      if (observed.active !== desired || (desired && !observed.healthy)) {
        if (!desired) await this.emitLocalState(id, prior).catch(() => undefined);
        throw new OptionalServicesError(
          'O serviço não atingiu o estado solicitado. Nenhuma preferência foi gravada.',
          503,
        );
      }

      try {
        if (row) {
          const updated = await this.delegate.updateMany({
            where: { service: id, version },
            data: { enabled: desired, version: { increment: 1 } },
          });
          if (updated.count !== 1) throw new OptionalServicesError('Configuração alterada por outra sessão.', 409);
        } else {
          await this.delegate.create({ data: { service: id, enabled: desired, version: 2 } });
        }
      } catch (error) {
        // Best-effort rollback. Never lie about successful persistence.
        if (observed.active !== prior) {
          await serviceControlClient.transition(id, prior ? 'start' : 'stop').catch(() => undefined);
        }
        await this.emitLocalState(id, prior).catch(() => undefined);
        throw error;
      }
      try {
        await this.emitLocalState(id, desired);
      } catch {
        // The policy is durable; state on the Manager must accurately show degraded
        // until the connection can be re-established, never silently roll back data.
      }
      return (await this.listing()).find((entry) => entry.id === id)!;
    } finally {
      this.inFlight.delete(id);
    }
  }
}

export function optionalServicesAdminError(error: unknown): { status: number; error: string } {
  if (error instanceof OptionalServicesError) return { status: error.status, error: error.message };
  if (error instanceof ServiceControlUnavailable) return { status: 503, error: error.message };
  return { status: 503, error: 'Não foi possível consultar ou alterar os serviços.' };
}
