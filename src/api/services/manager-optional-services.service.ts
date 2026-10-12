import { EventManager } from '@api/integrations/event/event.manager';
import { PrismaRepository } from '@api/repository/repository.service';
import { TranscriptionService } from '@api/services/transcription.service';

import {
  AgentServiceState,
  OPTIONAL_SERVICE_IDS,
  OptionalServiceId as ContainerServiceId,
  serviceControlClient,
  ServiceControlUnavailable,
} from './service-control-client';

export const MANAGED_SERVICE_IDS = ['traccar', 'pusher', 'sqs', 'kafka', 'nats', 'transcription'] as const;
export type ManagedServiceId = (typeof MANAGED_SERVICE_IDS)[number];

export class OptionalServicesError extends Error {
  constructor(
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = 'OptionalServicesError';
  }
}

type ServiceKind = 'container' | 'integration';
type ServiceDefinition = { title: string; description: string; kind: ServiceKind };
const CATALOG: Record<ManagedServiceId, ServiceDefinition> = {
  traccar: {
    title: 'Traccar',
    description: 'Rastreamento adicional e gerenciamento de frotas.',
    kind: 'container',
  },
  pusher: {
    title: 'Pusher',
    description: 'Publicação de eventos em canais Pusher, sem container próprio.',
    kind: 'integration',
  },
  sqs: {
    title: 'SQS',
    description: 'Integração com filas externas AWS SQS, sem container próprio.',
    kind: 'integration',
  },
  kafka: {
    title: 'Kafka e ZooKeeper',
    description: 'Publicação de eventos em tópicos Kafka e coordenação ZooKeeper.',
    kind: 'container',
  },
  nats: {
    title: 'NATS',
    description: 'Transporte opcional de mensagens e eventos NATS.',
    kind: 'container',
  },
  transcription: {
    title: 'Transcrição e ditado',
    description: 'Processamento de fala independente do envio e recebimento de mídia.',
    kind: 'container',
  },
};

const ENV_FLAGS: Record<ManagedServiceId, string> = {
  traccar: 'TRACCAR_ENABLED',
  pusher: 'PUSHER_ENABLED',
  sqs: 'SQS_ENABLED',
  kafka: 'KAFKA_ENABLED',
  nats: 'NATS_ENABLED',
  transcription: 'SPEECH_ENABLED',
};

type Setting = {
  service: ManagedServiceId;
  enabled: boolean;
  pendingDisable: boolean;
  version: number;
};

export type OptionalServiceListing = {
  id: ManagedServiceId;
  title: string;
  description: string;
  kind: ServiceKind;
  configured: boolean;
  enabled: boolean;
  pendingDisable: boolean;
  usageCount: number;
  version: number;
  manageable: boolean;
  canSchedule: boolean;
  status: 'active' | 'inactive' | 'degraded' | 'unmanaged';
  healthy: boolean | null;
  components: AgentServiceState['components'];
  warnings: string[];
};

function knownService(value: string): value is ManagedServiceId {
  return (MANAGED_SERVICE_IDS as readonly string[]).includes(value);
}

function containerService(id: ManagedServiceId): id is ContainerServiceId {
  return (OPTIONAL_SERVICE_IDS as readonly string[]).includes(id);
}

function envEnabled(id: ManagedServiceId): boolean {
  const value = process.env[ENV_FLAGS[id]];
  if (id === 'transcription') {
    return [value, process.env.TRANSCRIPTION_ENABLED].some((item) => item === 'true');
  }
  return value === 'true';
}

export class ManagerOptionalServicesService {
  private readonly inFlight = new Set<ManagedServiceId>();
  private readonly pendingAtBoot = new Set<ManagedServiceId>();

  constructor(
    private readonly prisma: PrismaRepository,
    private readonly events: EventManager,
    private readonly speech: TranscriptionService,
  ) {}

  private get delegate(): any {
    return (this.prisma as any).managerOptionalServiceSetting;
  }

  private applyLocal(id: ManagedServiceId, enabled: boolean): void {
    if (id === 'kafka') this.events.kafka.status = enabled;
    if (id === 'nats') this.events.nats.status = enabled;
    if (id === 'pusher') this.events.pusher.status = enabled;
    if (id === 'sqs') this.events.sqs.status = enabled;
    if (id === 'traccar') {
      process.env.TRACCAR_ENABLED = String(enabled);
      process.env.TRACCAR_MODE = enabled ? 'internal' : 'disabled';
    }
    if (id === 'transcription') {
      process.env.SPEECH_ENABLED = String(enabled);
      process.env.TRANSCRIPTION_ENABLED = String(enabled);
    }
  }

  private async applyTransport(id: ManagedServiceId, enabled: boolean): Promise<void> {
    this.applyLocal(id, enabled);
    if (id === 'kafka') {
      if (enabled) await this.events.kafka.init();
      else await this.events.kafka.disable();
    } else if (id === 'nats') {
      if (enabled) await this.events.nats.init();
      else {
        const connection = this.events.nats.natsClient;
        this.events.nats.natsClient = null;
        if (connection) await connection.drain();
      }
    } else if (id === 'pusher') {
      if (enabled) await this.events.pusher.init();
      else await this.events.pusher.disable();
    } else if (id === 'sqs') {
      if (enabled) await this.events.sqs.init();
      else await this.events.sqs.disable();
    } else if (id === 'transcription') {
      if (enabled) await this.speech.init();
      else await this.speech.shutdown();
    }
  }

  private async usage(id: ManagedServiceId): Promise<number> {
    if (id === 'traccar') {
      return (this.prisma as any).findHubTraccarBinding.count();
    }
    if (id === 'transcription') {
      return (this.prisma as any).transcriptionJob.count({
        where: { status: { in: ['queued', 'processing'] } },
      });
    }
    const local = await (this.prisma as any)[id].count({ where: { enabled: true } });
    const globalFlags: Record<string, boolean> = {
      kafka: process.env.KAFKA_GLOBAL_ENABLED === 'true',
      nats: process.env.NATS_GLOBAL_ENABLED === 'true',
      pusher: process.env.PUSHER_GLOBAL_ENABLED === 'true',
      sqs: process.env.SQS_GLOBAL_ENABLED === 'true',
    };
    const globallyEnabled = globalFlags[id] ?? false;
    const inFlight =
      id === 'pusher'
        ? this.events.pusher.pendingDeliveryCount
        : id === 'sqs'
          ? this.events.sqs.pendingDeliveryCount
          : 0;
    return local + (globallyEnabled ? 1 : 0) + inFlight;
  }

  /**
   * Read administrator decisions before EventManager.init() and WhatsApp startup.
   * A scheduled deactivation takes effect at the NEXT API boot, never in the
   * current process; speech with durable pending jobs stays enabled until safe.
   */
  public async restore(): Promise<void> {
    const rows: Setting[] = await this.delegate.findMany();
    for (const row of rows) {
      if (!knownService(row.service)) continue;
      if (row.service === 'traccar' && process.env.TRACCAR_MODE === 'external') continue;
      if (row.pendingDisable) {
        // Scheduling is not an authorization to interrupt live consumers.
        // Keep all transports available when any persisted binding or job exists.
        let consumers = 1;
        try {
          consumers = await this.usage(row.service);
        } catch {
          // Query failure must not disable a live feature.
        }
        if (consumers > 0) {
          this.applyLocal(row.service, true);
          continue;
        }
        this.pendingAtBoot.add(row.service);
        this.applyLocal(row.service, false);
      } else {
        this.applyLocal(row.service, Boolean(row.enabled));
      }
    }
  }

  /**
   * The reconciler is delayed until after HTTP startup. Only explicit
   * administrator choices are processed. It never stops databases.
   */
  public async reconcile(): Promise<void> {
    const rows: Setting[] = await this.delegate.findMany();
    for (const row of rows) {
      if (!knownService(row.service) || this.inFlight.has(row.service)) continue;
      const id = row.service;
      if (id === 'traccar' && process.env.TRACCAR_MODE === 'external') continue;
      this.inFlight.add(id);
      try {
        if (row.pendingDisable) {
          // Scheduled shutdowns are consumed only after a NEW API boot.
          if (!this.pendingAtBoot.has(id)) continue;
          // Recheck all integrations at boot, not just speech. A scheduled
          // disable cannot orphan messaging, tracking or audio bindings.
          if ((await this.usage(id)) > 0) continue;
          if (containerService(id)) {
            const actual = await serviceControlClient.status(id);
            if (actual.active) {
              const stopped = await serviceControlClient.transition(id, 'stop');
              if (stopped.active) continue;
            }
          } else {
            await this.applyTransport(id, false);
          }
          const result = await this.delegate.updateMany({
            where: { service: id, version: row.version, pendingDisable: true },
            data: { enabled: false, pendingDisable: false, version: { increment: 1 } },
          });
          if (result.count === 1) this.pendingAtBoot.delete(id);
          continue;
        }
        if (containerService(id)) {
          const actual = await serviceControlClient.status(id);
          if (actual.active !== Boolean(row.enabled) || (row.enabled && !actual.healthy)) {
            await serviceControlClient.transition(id, row.enabled ? 'start' : 'stop');
          }
        }
      } catch {
        // A failed host operation must not prevent HTTP or messaging startup.
      } finally {
        this.inFlight.delete(id);
      }
    }
  }

  public async featureFlags(): Promise<Record<string, boolean>> {
    const rows: Setting[] = await this.delegate.findMany();
    const saved = new Map(rows.map((row) => [row.service, Boolean(row.enabled)]));
    return Object.fromEntries(
      MANAGED_SERVICE_IDS.map((id) => [id, this.pendingAtBoot.has(id) ? false : (saved.get(id) ?? envEnabled(id))]),
    );
  }

  public async listing(): Promise<OptionalServiceListing[]> {
    const rows: Setting[] = await this.delegate.findMany();
    const stored = new Map(rows.map((row) => [row.service, row]));
    return Promise.all(
      MANAGED_SERVICE_IDS.map(async (id): Promise<OptionalServiceListing> => {
        const policy = stored.get(id);
        const enabled = policy ? Boolean(policy.enabled) : envEnabled(id);
        const pendingDisable = Boolean(policy?.pendingDisable);
        const warnings: string[] = [];
        let usageCount = 0;
        let usageVerified = true;
        try {
          usageCount = await this.usage(id);
        } catch {
          usageVerified = false;
          warnings.push('Não foi possível verificar os consumidores. Desativação imediata bloqueada.');
        }

        let actual: AgentServiceState | null = null;
        if (containerService(id)) {
          try {
            actual = await serviceControlClient.status(id);
          } catch {
            warnings.push('Controlador do host indisponível; estado do container não confirmado.');
          }
        } else {
          const active = id === 'pusher' ? this.events.pusher.status : this.events.sqs.status;
          actual = {
            service: id,
            active,
            healthy: true,
            components: [{ name: id, state: active ? 'running' : 'stopped', health: null }],
          };
        }

        if (pendingDisable) {
          warnings.push('Desativação programada para a próxima inicialização, com proteção de trabalhos pendentes.');
        } else if (actual && actual.active !== enabled) {
          warnings.push('O estado em execução difere da configuração desejada.');
        }
        if (usageCount > 0) {
          warnings.push('Há integrações, vínculos ou trabalhos utilizando este recurso.');
        }
        const manageable =
          Boolean(actual) && usageVerified && !(id === 'traccar' && process.env.TRACCAR_MODE === 'external');

        return {
          id,
          title: CATALOG[id].title,
          description: CATALOG[id].description,
          kind: CATALOG[id].kind,
          configured: Boolean(policy),
          enabled,
          pendingDisable,
          usageCount,
          version: policy?.version || 1,
          manageable,
          canSchedule: enabled && !(id === 'traccar' && process.env.TRACCAR_MODE === 'external'),
          status: !actual ? 'unmanaged' : !actual.active ? 'inactive' : actual.healthy ? 'active' : 'degraded',
          healthy: actual?.healthy ?? null,
          components: actual?.components || [],
          warnings,
        };
      }),
    );
  }

  private async persist(
    id: ManagedServiceId,
    row: Setting | null,
    enabled: boolean,
    pendingDisable: boolean,
  ): Promise<void> {
    const version = row?.version || 1;
    if (row) {
      const result = await this.delegate.updateMany({
        where: { service: id, version },
        data: { enabled, pendingDisable, version: { increment: 1 } },
      });
      if (result.count !== 1) throw new OptionalServicesError('Configuração alterada em outra sessão.', 409);
    } else {
      try {
        await this.delegate.create({
          data: { service: id, enabled, pendingDisable, version: 2 },
        });
      } catch {
        throw new OptionalServicesError('Configuração alterada em outra sessão.', 409);
      }
    }
  }

  public async save(input: {
    service: string;
    enabled: unknown;
    version: unknown;
    deferUntilRestart?: unknown;
  }): Promise<OptionalServiceListing> {
    if (!knownService(input.service)) throw new OptionalServicesError('Serviço desconhecido.', 404);
    const id = input.service;
    if (
      typeof input.enabled !== 'boolean' ||
      typeof input.version !== 'number' ||
      !Number.isInteger(input.version) ||
      input.version < 1 ||
      (input.deferUntilRestart !== undefined && typeof input.deferUntilRestart !== 'boolean')
    ) {
      throw new OptionalServicesError('Estado ou versão inválidos.');
    }
    if (input.deferUntilRestart && input.enabled) {
      throw new OptionalServicesError('Agendamento permitido somente para desativação.');
    }
    if (id === 'traccar' && process.env.TRACCAR_MODE === 'external') {
      throw new OptionalServicesError('Traccar externo é gerenciado pela integração existente.', 409);
    }
    if (this.inFlight.has(id)) throw new OptionalServicesError('Operação já em andamento.', 409);
    this.inFlight.add(id);
    try {
      const row: Setting | null = await this.delegate.findUnique({ where: { service: id } });
      const prior = row ? Boolean(row.enabled) : envEnabled(id);
      const version = row?.version || 1;
      if (version !== input.version) throw new OptionalServicesError('Recarregue: estado desatualizado.', 409);

      if (input.deferUntilRestart) {
        if (!prior) throw new OptionalServicesError('O serviço já está desativado.', 409);
        if (row?.pendingDisable) return (await this.listing()).find((item) => item.id === id)!;
        await this.persist(id, row, true, true);
        return (await this.listing()).find((item) => item.id === id)!;
      }

      if (input.enabled && row?.pendingDisable) {
        if (this.pendingAtBoot.has(id)) {
          if (containerService(id)) {
            const actual = await serviceControlClient.status(id);
            if (!actual.active || !actual.healthy) {
              const started = await serviceControlClient.transition(id, 'start');
              if (!started.active || !started.healthy) {
                throw new OptionalServicesError('Serviço não ficou saudável ao cancelar o agendamento.', 503);
              }
            }
          }
          await this.applyTransport(id, true);
        }
        await this.persist(id, row, true, false);
        this.pendingAtBoot.delete(id);
        return (await this.listing()).find((item) => item.id === id)!;
      }

      const desired = input.enabled;
      if (desired === prior) return (await this.listing()).find((item) => item.id === id)!;

      if (!desired) {
        const consumers = await this.usage(id);
        if (consumers > 0) {
          throw new OptionalServicesError(
            'Serviço em uso. Desative as integrações vinculadas ou programe a desativação para a próxima inicialização.',
            409,
          );
        }
      }
      if (id === 'traccar' && desired) {
        if (!process.env.TRACCAR_ADMIN_PASSWORD || !process.env.TRACCAR_DATABASE_PASSWORD) {
          throw new OptionalServicesError('Credenciais do Traccar devem estar provisionadas antes da ativação.', 409);
        }
      }
      if (id === 'sqs' && desired) {
        if (!process.env.SQS_ACCESS_KEY_ID || !process.env.SQS_SECRET_ACCESS_KEY || !process.env.SQS_REGION) {
          throw new OptionalServicesError('Configure as credenciais e a região SQS antes da ativação.', 409);
        }
      }
      let observed: AgentServiceState | null = null;
      if (containerService(id)) {
        try {
          observed = await serviceControlClient.status(id);
        } catch {
          throw new OptionalServicesError('Controlador seguro do host indisponível.', 503);
        }
      }
      // No destructive operations are allowed for databases or unrelated stacks.
      if (!desired) {
        try {
          await this.applyTransport(id, false);
          // A second usage check closes the race with an integration
          // enabled between the initial query and shutdown admission.
          if ((await this.usage(id)) > 0) {
            throw new OptionalServicesError('O recurso voltou a ser utilizado durante o desligamento.', 409);
          }
        } catch {
          await this.applyTransport(id, prior).catch(() => undefined);
          throw new OptionalServicesError('Há vínculos ou trabalhos em andamento; desligamento cancelado.', 409);
        }
      }
      try {
        if (containerService(id) && observed && (observed.active !== desired || (desired && !observed.healthy))) {
          observed = await serviceControlClient.transition(id, desired ? 'start' : 'stop');
          if (observed.active !== desired || (desired && !observed.healthy)) {
            throw new OptionalServicesError('Serviço não atingiu o estado solicitado.', 503);
          }
        }
        if (desired) await this.applyTransport(id, true);
        await this.persist(id, row, desired, false);
      } catch (error) {
        if (containerService(id) && observed && observed.active !== prior) {
          await serviceControlClient.transition(id, prior ? 'start' : 'stop').catch(() => undefined);
        }
        await this.applyTransport(id, prior).catch(() => undefined);
        throw error;
      }
      return (await this.listing()).find((item) => item.id === id)!;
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
