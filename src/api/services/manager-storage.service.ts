import {
  BUCKET,
  deleteStoredFile,
  listBucketObjects,
  MANAGED_OBJECT_PREFIX,
  managedObjectKey,
  minioEnabled,
  StoredObjectSummary,
} from '@api/integrations/storage/s3/libs/minio.server';
import { PrismaRepository } from '@api/repository/repository.service';
import { Logger } from '@config/logger.config';
import { prismaJsonPath } from '@utils/prismaJsonPath';
import { randomBytes } from 'crypto';

import { diagnostics } from '../../diagnostics/diagnostics.service';

export const STORAGE_STATUS_RESOURCE = 'status-broadcast';
export const STORAGE_PLAN_TTL_MS = 5 * 60 * 1000;

type StorageScope = 'global' | 'instance';
type StorageResource = {
  key: string;
  label: string;
  objectCount: number;
  mediaCount: number;
  bytes: number;
  cleanable: boolean;
  note?: string;
};

export type ManagerStorageOverview = {
  enabled: boolean;
  bucket: string | null;
  managedPrefix: string;
  generatedAt: string;
  truncated: boolean;
  objectCount: number;
  totalBytes: number;
  managedObjectCount: number;
  managedBytes: number;
  untrackedObjectCount: number;
  untrackedBytes: number;
  databaseMediaCount: number;
  missingObjectCount: number;
  resources: StorageResource[];
  instances: Array<{
    id: string;
    name: string;
    databaseMediaCount: number;
    objectCount: number;
    bytes: number;
    missingObjectCount: number;
  }>;
  cleanup: {
    supportedResources: Array<{ key: string; label: string; safe: boolean }>;
    policy: string;
  };
};

type StorageMedia = {
  id: string;
  fileName: string;
  type: string;
  mimetype: string;
  createdAt: Date | null;
  instanceId: string;
  Message?: { id?: string; key?: unknown; messageTimestamp?: number } | null;
};

type CleanupCandidate = {
  messageId: string;
  instanceId: string;
  fileName: string | null;
  bytes: number;
  resource: string;
  messageTimestamp: number | null;
  kind?: 'status' | 'media' | 'orphan';
  mediaId?: string;
  objectKey?: string;
  createdAt?: string | null;
};

type CleanupPlan = {
  id: string;
  scope: StorageScope;
  instanceId?: string;
  resource: string;
  expiresAt: number;
  candidates: CleanupCandidate[];
  olderThanDays?: number;
  requiresForce?: boolean;
};

type StorageRepository = Pick<PrismaRepository, 'media' | 'message' | 'instance'>;

export class ManagerStorageError extends Error {
  constructor(
    message: string,
    public readonly status = 503,
  ) {
    super(message);
    this.name = 'ManagerStorageError';
  }
}

function positiveInteger(value: unknown, fallback: number, maximum: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(0, Math.floor(parsed)));
}

function remoteJid(key: unknown): string {
  if (!key || typeof key !== 'object') return '';
  return String((key as Record<string, unknown>).remoteJid || '');
}

function resourceFor(media: StorageMedia): string {
  if (remoteJid(media.Message?.key) === 'status@broadcast') return STORAGE_STATUS_RESOURCE;
  const type = String(media.type || '')
    .trim()
    .toLowerCase();
  const mimetype = String(media.mimetype || '')
    .trim()
    .toLowerCase();
  return type || mimetype.split('/')[0] || 'other';
}

function resourceLabel(key: string): string {
  if (key === STORAGE_STATUS_RESOURCE) return 'Status/broadcast';
  if (key === 'image') return 'Imagens';
  if (key === 'video') return 'Vídeos';
  if (key === 'audio') return 'Áudios';
  if (key === 'document') return 'Documentos';
  return key === 'other' ? 'Outros' : key;
}

/**
 * Read and clean only application-owned MinIO media. The service intentionally
 * never exposes credentials, presigned URLs, container paths, or arbitrary
 * object deletion to the Manager.
 */
export class ManagerStorageService {
  private readonly logger = new Logger(ManagerStorageService.name);
  private readonly plans = new Map<string, CleanupPlan>();
  private running = false;
  private scheduler?: NodeJS.Timeout;
  private scheduling = false;

  constructor(private readonly prismaRepository: StorageRepository) {}

  /** Persisted, optimistic-lock policy. Automatic deletion defaults ONLY to expired status. */

  /** Bounded server-side pagination for the latest rolling 24-hour window. */
  public async cleanupHistory(input: { page?: number; limit?: number; until?: string } = {}) {
    const page = input.page ?? 1;
    const limit = input.limit ?? 100;
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 100000 ||
      !Number.isInteger(limit) ||
      ![25, 50, 100, 200].includes(limit)
    )
      throw new ManagerStorageError('Paginação de execuções inválida.', 400);
    const now = Date.now();
    const until = input.until === undefined ? new Date(now) : new Date(input.until);
    if (
      Number.isNaN(until.getTime()) ||
      (input.until !== undefined &&
        (typeof input.until !== 'string' ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.until) ||
          until.getTime() > now + 60000 ||
          now - until.getTime() > 24 * 3600 * 1000))
    )
      throw new ManagerStorageError('Janela de 24 horas inválida.', 400);
    const since = new Date(until.getTime() - 24 * 3600 * 1000);
    const where = { createdAt: { gte: since, lte: until } };
    const delegate = (this.prismaRepository as any).storageCleanupExecution;
    const [total, rows] = await Promise.all([
      delegate.count({ where }),
      delegate.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      items: rows.map((item: any) => ({ ...item, freedBytes: Number(item.freedBytes || 0) })),
      total,
      page,
      pageSize: limit,
      totalPages: Math.ceil(total / limit),
      from: since.toISOString(),
      until: until.toISOString(),
    };
  }

  public async cleanupPolicy() {
    const delegate = (this.prismaRepository as any).storageCleanupPolicy;
    const row = await delegate.upsert({
      where: { id: 1 },
      create: { id: 1 },
      update: {},
    });
    return {
      version: row.version,
      enabled: row.enabled,
      statusRetentionHours: row.statusRetentionHours,
      runEveryHours: row.runEveryHours,
      orphanCleanupEnabled: row.orphanCleanupEnabled,
      orphanRetentionHours: row.orphanRetentionHours,
      rules: Array.isArray(row.rules) ? row.rules : [],
      lastRunAt: row.lastRunAt,
      nextRunAt: row.nextRunAt,
      updatedAt: row.updatedAt,
    };
  }

  public async saveCleanupPolicy(input: any) {
    if (
      !input ||
      !Number.isInteger(input.version) ||
      typeof input.enabled !== 'boolean' ||
      typeof input.orphanCleanupEnabled !== 'boolean'
    ) {
      throw new ManagerStorageError('Política de armazenamento inválida.', 400);
    }
    const bounded = (value: unknown, max: number) =>
      Number.isInteger(value) && Number(value) >= 24 && Number(value) <= max;
    if (
      !bounded(input.statusRetentionHours, 24 * 3650) ||
      !Number.isInteger(input.runEveryHours) ||
      input.runEveryHours < 1 ||
      input.runEveryHours > 720 ||
      !bounded(input.orphanRetentionHours, 24 * 3650) ||
      !Array.isArray(input.rules) ||
      input.rules.length > 30
    ) {
      throw new ManagerStorageError(
        'Periodicidade ou regras inválidas. A retenção automática mínima é de 24 horas.',
        400,
      );
    }
    const rules: Array<{ resource: string; enabled: boolean; retentionHours: number; allowReferencedMedia: boolean }> =
      [];
    const seen = new Set<string>();
    for (const candidate of input.rules) {
      const resource = String(candidate?.resource || '')
        .trim()
        .toLowerCase();
      if (
        !/^[a-z0-9_-]{1,100}$/.test(resource) ||
        ['all', 'status-broadcast', 'untracked'].includes(resource) ||
        seen.has(resource) ||
        typeof candidate?.enabled !== 'boolean' ||
        typeof candidate?.allowReferencedMedia !== 'boolean' ||
        !bounded(candidate?.retentionHours, 24 * 3650)
      ) {
        throw new ManagerStorageError('Regra por recurso inválida ou duplicada.', 400);
      }
      seen.add(resource);
      if (candidate.enabled && !candidate.allowReferencedMedia) {
        throw new ManagerStorageError('Ative autorização explícita para automatizar mídias referenciadas.', 400);
      }
      if (candidate.enabled && candidate.allowReferencedMedia && input.confirmation !== 'ATIVAR EXCLUSAO AUTOMATICA') {
        throw new ManagerStorageError('Confirme ATIVAR EXCLUSAO AUTOMATICA para mídias ainda referenciadas.', 400);
      }
      rules.push({
        resource,
        enabled: candidate.enabled,
        retentionHours: candidate.retentionHours,
        allowReferencedMedia: candidate.allowReferencedMedia,
      });
    }
    const delegate = (this.prismaRepository as any).storageCleanupPolicy;
    const updated = await delegate.updateMany({
      where: { id: 1, version: input.version },
      data: {
        enabled: input.enabled,
        statusRetentionHours: input.statusRetentionHours,
        runEveryHours: input.runEveryHours,
        orphanCleanupEnabled: input.orphanCleanupEnabled,
        orphanRetentionHours: input.orphanRetentionHours,
        rules,
        nextRunAt: null,
        version: { increment: 1 },
      },
    });
    if (Number(updated?.count || 0) !== 1) {
      throw new ManagerStorageError('A política foi alterada por outra sessão. Atualize antes de salvar.', 409);
    }
    return this.cleanupPolicy();
  }

  /**
   * Multi-process scheduler: the database lease elects at most one executor.
   * Keep the timer unref'd; S3/SQL failures never block API startup.
   */
  public startScheduler(statusPrune: (retentionSeconds: number) => Promise<void>) {
    if (this.scheduler || process.env.STORAGE_CLEANUP_SCHEDULER_ENABLED === 'false') return;
    const tick = () =>
      void this.runScheduledCleanup(statusPrune).catch(() => {
        this.logger.warn('Falha isolada no agendamento de retenção. O próximo ciclo tentará novamente.');
      });
    this.scheduler = setInterval(tick, 5 * 60_000);
    this.scheduler.unref?.();
    const initial = setTimeout(tick, 15_000);
    initial.unref?.();
  }

  public async runScheduledCleanup(statusPrune: (retentionSeconds: number) => Promise<void>) {
    if (this.scheduling || !minioEnabled()) return;
    this.scheduling = true;
    const delegate = (this.prismaRepository as any).storageCleanupPolicy;
    const now = new Date();
    const leaseUntil = new Date(Math.ceil(Date.now() / 1000) * 1000 + 30 * 60_000);
    let claimed = false;
    let intervalHours = 24;
    let incomplete = false;
    try {
      const policy = await this.cleanupPolicy();
      if (!policy.enabled || (policy.nextRunAt && new Date(policy.nextRunAt) > now)) return;
      intervalHours = policy.runEveryHours;
      const claim = await delegate.updateMany({
        where: {
          id: 1,
          enabled: true,
          version: policy.version,
          AND: [
            { OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }] },
            { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
          ],
        },
        data: { leaseUntil },
      });
      if (Number(claim?.count || 0) !== 1) return;
      claimed = true;

      // Existing status handler preserves WhatsApp's published-status lifecycle.
      await statusPrune(policy.statusRetentionHours * 3600);
      const rules = [
        ...(policy.orphanCleanupEnabled
          ? [{ resource: 'untracked', retentionHours: policy.orphanRetentionHours, allowReferencedMedia: false }]
          : []),
        ...policy.rules.filter((rule: any) => rule.enabled === true && rule.allowReferencedMedia === true),
      ];
      for (const rule of rules) {
        let budget = 1500;
        while (budget > 0) {
          const preview = await this.cleanupPreview({
            scope: 'global',
            resource: rule.resource,
            olderThanDays: Math.ceil(rule.retentionHours / 24),
            limit: Math.min(budget, 100),
          });
          if (!preview.count) break;
          const result = await this.cleanup({
            planId: preview.planId,
            confirm: true,
            confirmation: 'LIMPAR TUDO',
          });
          if (result.failed || result.skipped || result.removed === 0) {
            incomplete = true;
            break;
          }
          budget -= result.removed;
          if ('remaining' in preview && preview.remaining > 0 && budget <= 0) incomplete = true;
        }
      }
      this.logger.info('Retenção programada executada (modo protegido e por regras explícitas).');
    } catch (error) {
      incomplete = true;
      this.logger.warn('Retenção automática adiada por indisponibilidade ou falha de execução.');
      throw error;
    } finally {
      this.scheduling = false;
      if (claimed) {
        const nextRunAt = new Date(Date.now() + (incomplete ? 5 / 60 : intervalHours) * 3600_000);
        try {
          await delegate.updateMany({
            where: { id: 1, leaseUntil },
            data: { leaseUntil: null, lastRunAt: new Date(), nextRunAt },
          });
        } catch {
          this.logger.warn('Não foi possível registrar o próximo agendamento de retenção.');
        }
      }
    }
  }

  public async overview(instanceId?: string): Promise<ManagerStorageOverview> {
    const snapshot = await this.snapshot();
    return this.toOverview(snapshot, instanceId);
  }

  public async cleanupPreview(input: {
    scope?: StorageScope;
    instanceId?: string;
    resource?: string;
    olderThanDays?: number;
    limit?: number;
  }) {
    if (!minioEnabled()) {
      throw new ManagerStorageError('MinIO não está habilitado nesta instalação.', 409);
    }

    const scope: StorageScope = input.scope === 'instance' ? 'instance' : 'global';
    const instanceId = String(input.instanceId || '').trim();
    if (scope === 'instance' && !instanceId) {
      throw new ManagerStorageError('Informe a instância para uma limpeza individual.', 400);
    }

    const resource = String(input.resource || STORAGE_STATUS_RESOURCE)
      .trim()
      .toLowerCase();
    if (resource !== STORAGE_STATUS_RESOURCE) {
      return this.cleanupPreviewExtended({ ...input, scope, instanceId, resource });
    }

    const olderThanDays = positiveInteger(input.olderThanDays, 1, 3650);
    const limit = Math.min(500, Math.max(1, positiveInteger(input.limit, 100, 500)));
    const cutoff = Math.floor(Date.now() / 1000) - olderThanDays * 24 * 60 * 60;
    const where: any = {
      AND: [
        { key: { path: prismaJsonPath('remoteJid'), equals: 'status@broadcast' } },
        ...(instanceId ? [{ instanceId }] : []),
        ...(olderThanDays > 0 ? [{ messageTimestamp: { lte: cutoff } }] : []),
      ],
    };

    const rows = (await (this.prismaRepository.message as any).findMany({
      where,
      orderBy: { messageTimestamp: 'asc' },
      take: limit,
      select: {
        id: true,
        instanceId: true,
        key: true,
        messageTimestamp: true,
        Media: { select: { fileName: true } },
      },
    })) as Array<{
      id: string;
      instanceId: string;
      key: unknown;
      messageTimestamp: number;
      Media?: { fileName: string } | null;
    }>;

    let objects: StoredObjectSummary[];
    try {
      objects = (await listBucketObjects()).objects;
    } catch (error) {
      this.logger.warn(`Unable to inspect MinIO for a cleanup preview: ${error?.message || error}`);
      throw new ManagerStorageError('Não foi possível consultar o MinIO para preparar a limpeza.', 503);
    }
    const objectByKey = new Map(objects.map((object) => [object.key, object]));
    const candidates: CleanupCandidate[] = rows
      .filter((row) => remoteJid(row.key) === 'status@broadcast')
      .map((row) => {
        const fileName = row.Media?.fileName || null;
        const object = fileName ? objectByKey.get(managedObjectKey(fileName) || '') : undefined;
        return {
          messageId: row.id,
          instanceId: row.instanceId,
          fileName,
          bytes: object?.size || 0,
          resource: STORAGE_STATUS_RESOURCE,
          messageTimestamp: Number.isFinite(Number(row.messageTimestamp)) ? Number(row.messageTimestamp) : null,
        };
      });

    const plan: CleanupPlan = {
      id: randomBytes(24).toString('hex'),
      scope,
      ...(instanceId ? { instanceId } : {}),
      resource,
      expiresAt: Date.now() + STORAGE_PLAN_TTL_MS,
      candidates,
      olderThanDays,
    };
    this.plans.set(plan.id, plan);
    this.prunePlans();

    const instances = await this.prismaRepository.instance.findMany({ select: { id: true, name: true } });
    const names = new Map(instances.map((item) => [item.id, item.name]));
    return {
      planId: plan.id,
      expiresAt: new Date(plan.expiresAt).toISOString(),
      scope,
      instanceId: instanceId || null,
      resource,
      count: candidates.length,
      bytes: candidates.reduce((total, item) => total + item.bytes, 0),
      candidates: candidates.map((item) => ({
        ...item,
        instanceName: names.get(item.instanceId) || item.instanceId,
        timestamp: item.messageTimestamp ? new Date(item.messageTimestamp * 1000).toISOString() : null,
      })),
      warning:
        'A confirmação remove somente mensagens status@broadcast e a mídia vinculada. Objetos externos, sessões e integrações não são tocados.',
    };
  }

  public async cleanup(input: { planId?: string; confirm?: boolean; confirmation?: string }) {
    const planId = String(input.planId || '').trim();
    if (!planId || input.confirm !== true) {
      throw new ManagerStorageError('Confirme explicitamente o plano de limpeza antes de executar.', 400);
    }
    const plan = this.plans.get(planId);
    if (!plan || plan.expiresAt <= Date.now()) {
      this.plans.delete(planId);
      throw new ManagerStorageError('O plano de limpeza expirou. Gere uma nova prévia.', 409);
    }

    if (plan.requiresForce && input.confirmation !== 'LIMPAR TUDO') {
      throw new ManagerStorageError('Digite LIMPAR TUDO para autorizar a remoção de mídias referenciadas.', 400);
    }
    if (this.running) throw new ManagerStorageError('Já existe uma limpeza em andamento. Aguarde sua conclusão.', 409);
    this.running = true;
    const executionId = randomBytes(20).toString('hex');
    try {
      await (this.prismaRepository as any).storageCleanupExecution.create({
        data: {
          id: executionId,
          scope: plan.scope,
          instanceId: plan.instanceId || null,
          resource: plan.resource,
          mode: 'manual',
          status: 'running',
          requested: plan.candidates.length,
        },
      });
    } catch {
      this.running = false;
      throw new ManagerStorageError('Não foi possível criar a auditoria da limpeza.', 503);
    }
    let removed = 0;
    let failed = 0;
    let skipped = 0;
    let freedBytes = 0;
    const failures: string[] = [];

    try {
      for (const candidate of plan.candidates) {
        if (candidate.kind === 'orphan' || candidate.kind === 'media') {
          try {
            const result = await this.removeExtendedCandidate(candidate, plan);
            if (result === 'skipped') skipped += 1;
            else if (result === 'removed') {
              removed += 1;
              freedBytes += candidate.bytes;
            } else {
              // A still-shared object loses a reference but releases no physical bytes.
              removed += 1;
            }
          } catch {
            failed += 1;
            failures.push('Falha ao remover mídia ou objeto gerenciado; consulte os logs do servidor.');
          }
          continue;
        }
        try {
          const current = await (this.prismaRepository.message as any).findUnique({
            where: { id: candidate.messageId },
            select: {
              id: true,
              instanceId: true,
              key: true,
              messageTimestamp: true,
              Media: { select: { fileName: true } },
            },
          });
          if (
            !current ||
            current.instanceId !== candidate.instanceId ||
            remoteJid(current.key) !== 'status@broadcast' ||
            (plan.olderThanDays &&
              Number(current.messageTimestamp) > Math.floor(Date.now() / 1000) - plan.olderThanDays * 86400) ||
            (plan.scope === 'instance' && current.instanceId !== plan.instanceId)
          ) {
            skipped += 1;
            continue;
          }

          const fileName = current.Media?.fileName ? String(current.Media.fileName) : '';
          if (fileName !== (candidate.fileName || '')) {
            skipped += 1;
            continue;
          }
          if (fileName && !managedObjectKey(fileName)) {
            failed += 1;
            failures.push(`${candidate.messageId}: nome de arquivo não gerenciado`);
            continue;
          }
          const hasSharedReferences =
            fileName &&
            (await (this.prismaRepository.media as any).count({
              where: { fileName, messageId: { not: candidate.messageId } },
            })) > 0;
          if (fileName && !hasSharedReferences && !(await deleteStoredFile(fileName))) {
            failed += 1;
            failures.push(`${candidate.messageId}: MinIO não confirmou a remoção`);
            continue;
          }

          await (this.prismaRepository.message as any).deleteMany({ where: { id: candidate.messageId } });
          removed += 1;
          if (!hasSharedReferences) freedBytes += candidate.bytes;
        } catch (error) {
          failed += 1;
          failures.push(`${candidate.messageId}: ${error?.message || 'falha inesperada'}`);
        }
      }
    } finally {
      this.running = false;
      this.plans.delete(planId);
    }
    await (this.prismaRepository as any).storageCleanupExecution.update({
      where: { id: executionId },
      data: {
        status: failed ? 'partial' : 'completed',
        removed,
        skipped,
        failed,
        freedBytes: BigInt(Math.floor(freedBytes)),
        finishedAt: new Date(),
      },
    });
    diagnostics.record({
      code: 'storage.cleanup',
      scope: plan.scope,
      mode: 'manual',
      status: failed ? 'partial' : 'completed',
      requested: plan.candidates.length,
      removed,
      skipped,
      failed,
      freedBytes,
    });
    return {
      executionId,
      status: failed ? 'partial' : 'completed',
      requested: plan.candidates.length,
      removed,
      skipped,
      failed,
      freedBytes,
      failures,
    };
  }

  /**
   * Advanced deletion is ALWAYS interactive and requires explicit force confirmation.
   * Automatic retention deliberately never uses this method. Only keys under the
   * application's own managed prefix can be removed.
   */
  private async cleanupPreviewExtended(input: {
    scope: StorageScope;
    instanceId: string;
    resource: string;
    olderThanDays?: number;
    limit?: number;
  }) {
    const { scope, instanceId, resource } = input;
    if (resource === 'untracked' && scope === 'instance') {
      throw new ManagerStorageError('Objetos órfãos não podem ser atribuídos com segurança a uma instância.', 400);
    }
    if (!/^[a-z0-9_-]{1,100}$/.test(resource)) {
      throw new ManagerStorageError('Recurso de armazenamento inválido.', 400);
    }
    const olderThanDays = positiveInteger(input.olderThanDays, 0, 3650);
    const limit = Math.min(500, Math.max(1, positiveInteger(input.limit, 100, 500)));
    const cutoff = Date.now() - olderThanDays * 86_400_000;
    const snapshot = await this.snapshot();
    if (snapshot.truncated) throw new ManagerStorageError('Varredura parcial: a limpeza foi bloqueada.', 409);
    if (scope === 'instance' && !snapshot.instances.some((item) => item.id === instanceId)) {
      throw new ManagerStorageError('Instância não encontrada.', 404);
    }
    const mediaKeys = new Set(snapshot.media.map((row) => managedObjectKey(row.fileName)).filter(Boolean));
    const objects = new Map(snapshot.objects.map((object) => [object.key, object]));
    const candidates: CleanupCandidate[] = [];
    if (resource !== 'untracked') {
      for (const row of snapshot.media) {
        if (instanceId && row.instanceId !== instanceId) continue;
        if (resource !== 'all' && resourceFor(row) !== resource) continue;
        const key = managedObjectKey(row.fileName);
        if (!key) continue;
        const createdAt = row.createdAt ? new Date(row.createdAt).getTime() : NaN;
        // Unknown age is never selected by a retention/age criterion.
        if (olderThanDays && (!Number.isFinite(createdAt) || createdAt > cutoff)) continue;
        candidates.push({
          messageId: row.Message?.id || '',
          mediaId: row.id,
          instanceId: row.instanceId,
          fileName: row.fileName,
          objectKey: key,
          bytes: objects.get(key)?.size || 0,
          resource: resourceFor(row),
          messageTimestamp: Number(row.Message?.messageTimestamp) || null,
          kind: 'media',
          createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
        });
      }
    }
    if ((resource === 'all' || resource === 'untracked') && !instanceId) {
      for (const object of snapshot.objects) {
        if (!object.key.startsWith(MANAGED_OBJECT_PREFIX) || mediaKeys.has(object.key)) continue;
        const lastModified = object.lastModified ? new Date(object.lastModified).getTime() : NaN;
        if (olderThanDays && (!Number.isFinite(lastModified) || lastModified > cutoff)) continue;
        candidates.push({
          messageId: '',
          instanceId: '',
          fileName: object.key.slice(MANAGED_OBJECT_PREFIX.length),
          objectKey: object.key,
          bytes: object.size,
          resource: 'untracked',
          messageTimestamp: null,
          kind: 'orphan',
          createdAt: object.lastModified,
        });
      }
    }
    candidates.sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
    const selected = candidates.slice(0, limit);
    const plan: CleanupPlan = {
      id: randomBytes(24).toString('hex'),
      scope,
      ...(instanceId ? { instanceId } : {}),
      resource,
      expiresAt: Date.now() + STORAGE_PLAN_TTL_MS,
      candidates: selected,
      olderThanDays,
      requiresForce: true,
    };
    this.plans.set(plan.id, plan);
    this.prunePlans();
    const names = new Map(snapshot.instances.map((item) => [item.id, item.name]));
    return {
      planId: plan.id,
      expiresAt: new Date(plan.expiresAt).toISOString(),
      scope,
      instanceId: instanceId || null,
      resource,
      count: selected.length,
      totalEligible: candidates.length,
      remaining: Math.max(0, candidates.length - selected.length),
      bytes: selected.reduce((sum, item) => sum + item.bytes, 0),
      candidates: selected.map((item) => ({
        ...item,
        instanceName: names.get(item.instanceId) || (item.kind === 'orphan' ? 'Sem referência' : item.instanceId),
        timestamp: item.createdAt,
      })),
      warning:
        'Exclusão definitiva. Mensagens podem permanecer sem mídia; integrações e URLs externas podem perder acesso. Somente o prefixo gerenciado será alterado. Buckets externos e sessões não serão tocados.',
    };
  }

  private async removeExtendedCandidate(
    candidate: CleanupCandidate,
    plan: CleanupPlan,
  ): Promise<'removed' | 'shared' | 'skipped'> {
    if (!candidate.objectKey?.startsWith(MANAGED_OBJECT_PREFIX) || !candidate.fileName) return 'skipped';
    if (managedObjectKey(candidate.fileName) !== candidate.objectKey) return 'skipped';
    const cutoff = Date.now() - (plan.olderThanDays || 0) * 86_400_000;
    const media = this.prismaRepository.media as any;
    if (candidate.kind === 'media') {
      const current = await media.findUnique({
        where: { id: candidate.mediaId },
        select: {
          id: true,
          fileName: true,
          type: true,
          mimetype: true,
          createdAt: true,
          instanceId: true,
          Message: { select: { key: true } },
        },
      });
      if (
        !current ||
        current.fileName !== candidate.fileName ||
        current.instanceId !== candidate.instanceId ||
        (plan.scope === 'instance' && current.instanceId !== plan.instanceId) ||
        (plan.resource !== 'all' && resourceFor(current) !== plan.resource)
      )
        return 'skipped';
      if (plan.olderThanDays && (!current.createdAt || new Date(current.createdAt).getTime() > cutoff))
        return 'skipped';
      // Commit the unlink before deleting the physical object. A MinIO failure
      // then leaves a reclaimable orphan instead of a dangling database reference.
      const result = await media.deleteMany({
        where: { id: current.id, fileName: current.fileName, instanceId: current.instanceId },
      });
      if (!result?.count) throw new ManagerStorageError('Mídia alterada durante a execução.', 409);
      if (await media.count({ where: { fileName: current.fileName } })) return 'shared';
      if (!(await deleteStoredFile(current.fileName))) {
        throw new ManagerStorageError(
          'Mídia desvinculada. O objeto órfão poderá ser recuperado na próxima limpeza.',
          503,
        );
      }
      return 'removed';
    }
    if (plan.scope !== 'global' || (plan.resource !== 'all' && plan.resource !== 'untracked')) return 'skipped';
    // Cross-check database at execution time, including media created since preview.
    if (await media.count({ where: { fileName: candidate.fileName } })) return 'skipped';
    const rechecked = await listBucketObjects(candidate.objectKey);
    if (rechecked.truncated) return 'skipped';
    const current = rechecked.objects.find((item) => item.key === candidate.objectKey);
    if (!current) return 'skipped';
    if (plan.olderThanDays && (!current.lastModified || new Date(current.lastModified).getTime() > cutoff))
      return 'skipped';
    if (!(await deleteStoredFile(candidate.fileName))) {
      throw new ManagerStorageError('O MinIO não confirmou a exclusão do objeto órfão.', 503);
    }
    return 'removed';
  }

  private async snapshot() {
    let objectResult: { objects: StoredObjectSummary[]; truncated: boolean };
    try {
      objectResult = await listBucketObjects();
    } catch (error) {
      this.logger.warn(`Unable to inspect MinIO bucket: ${error?.message || error}`);
      throw new ManagerStorageError('Não foi possível consultar o MinIO nesta instalação.', 503);
    }

    const [media, instances] = await Promise.all([
      (this.prismaRepository.media as any).findMany({
        select: {
          id: true,
          fileName: true,
          type: true,
          mimetype: true,
          createdAt: true,
          instanceId: true,
          Message: { select: { id: true, key: true, messageTimestamp: true } },
        },
      }),
      (this.prismaRepository.instance as any).findMany({
        select: { id: true, name: true },
      }),
    ]);

    return {
      objects: objectResult.objects,
      truncated: objectResult.truncated,
      media: media as StorageMedia[],
      instances,
    };
  }

  private toOverview(snapshot: Awaited<ReturnType<ManagerStorageService['snapshot']>>, instanceId?: string) {
    const objectByKey = new Map(snapshot.objects.map((object) => [object.key, object]));
    const mediaByKey = new Map<string, StorageMedia[]>();
    for (const media of snapshot.media) {
      const key = managedObjectKey(media.fileName);
      if (!key) continue;
      const current = mediaByKey.get(key) || [];
      current.push(media);
      mediaByKey.set(key, current);
    }

    // Keep one complete database snapshot so that the global integrity report
    // remains accurate even when the Manager is displaying one instance. The
    // resource and usage totals below are scoped to the selected instance.
    const scopedMedia = instanceId ? snapshot.media.filter((media) => media.instanceId === instanceId) : snapshot.media;
    const scopedObjectKeys = new Set<string>();
    for (const media of scopedMedia) {
      const key = managedObjectKey(media.fileName);
      if (key && objectByKey.has(key)) scopedObjectKeys.add(key);
    }

    const resourceMap = new Map<string, StorageResource>();
    const instanceMap = new Map<
      string,
      {
        id: string;
        name: string;
        databaseMediaCount: number;
        objectCount: number;
        bytes: number;
        missingObjectCount: number;
        keys: Set<string>;
      }
    >();
    for (const instance of snapshot.instances.filter((item) => !instanceId || item.id === instanceId)) {
      instanceMap.set(instance.id, {
        id: instance.id,
        name: instance.name,
        databaseMediaCount: 0,
        objectCount: 0,
        bytes: 0,
        missingObjectCount: 0,
        keys: new Set(),
      });
    }

    let managedBytes = 0;
    let managedObjectCount = 0;
    let missingObjectCount = 0;
    const managedKeys = new Set<string>();
    for (const media of scopedMedia) {
      const instance = instanceMap.get(media.instanceId) || {
        id: media.instanceId,
        name: media.instanceId,
        databaseMediaCount: 0,
        objectCount: 0,
        bytes: 0,
        missingObjectCount: 0,
        keys: new Set<string>(),
      };
      instanceMap.set(media.instanceId, instance);
      instance.databaseMediaCount += 1;
      const key = managedObjectKey(media.fileName);
      const object = key ? objectByKey.get(key) : undefined;
      const resourceKey = resourceFor(media);
      const resource = resourceMap.get(resourceKey) || {
        key: resourceKey,
        label: resourceLabel(resourceKey),
        objectCount: 0,
        mediaCount: 0,
        bytes: 0,
        cleanable: resourceKey === STORAGE_STATUS_RESOURCE,
        ...(resourceKey !== STORAGE_STATUS_RESOURCE
          ? { note: 'Não limpar automaticamente: pode estar ligado a mensagens ou integrações externas.' }
          : {}),
      };
      resource.mediaCount += 1;
      if (!object) {
        missingObjectCount += 1;
        instance.missingObjectCount += 1;
      } else if (key && !managedKeys.has(key)) {
        managedKeys.add(key);
        managedBytes += object.size;
        managedObjectCount += 1;
        resource.objectCount += 1;
        resource.bytes += object.size;
        if (!instance.keys.has(key)) {
          instance.keys.add(key);
          instance.objectCount += 1;
          instance.bytes += object.size;
        }
      }
      resourceMap.set(resourceKey, resource);
    }

    const scopedObjects = instanceId
      ? snapshot.objects.filter((object) => scopedObjectKeys.has(object.key))
      : snapshot.objects;
    const totalBytes = scopedObjects.reduce((total, object) => total + object.size, 0);
    const untrackedObjects = snapshot.objects.filter(
      (object) => object.key.startsWith(MANAGED_OBJECT_PREFIX) && !mediaByKey.has(object.key),
    );
    const result: ManagerStorageOverview = {
      enabled: minioEnabled(),
      bucket: minioEnabled() ? String(BUCKET.BUCKET_NAME || '') || null : null,
      managedPrefix: MANAGED_OBJECT_PREFIX,
      generatedAt: new Date().toISOString(),
      truncated: snapshot.truncated,
      objectCount: scopedObjects.length,
      totalBytes,
      managedObjectCount,
      managedBytes,
      untrackedObjectCount: untrackedObjects.length,
      untrackedBytes: untrackedObjects.reduce((total, object) => total + object.size, 0),
      databaseMediaCount: scopedMedia.length,
      missingObjectCount,
      resources: [...resourceMap.values()].sort((a, b) => b.bytes - a.bytes),
      instances: [...instanceMap.values()]
        .map(({ id, name, databaseMediaCount, objectCount, bytes, missingObjectCount }) => ({
          id,
          name,
          databaseMediaCount,
          objectCount,
          bytes,
          missingObjectCount,
        }))
        .sort((a, b) => b.bytes - a.bytes),
      cleanup: {
        supportedResources: [
          { key: STORAGE_STATUS_RESOURCE, label: 'Status/broadcast', safe: true },
          { key: 'all', label: 'Todas as mídias gerenciadas', safe: false },
          { key: 'untracked', label: 'Órfãos gerenciados', safe: false },
          ...[...resourceMap.values()]
            .filter((item) => item.key !== STORAGE_STATUS_RESOURCE)
            .map((item) => ({ key: item.key, label: item.label, safe: false })),
        ],
        policy:
          'Automática: somente Status/broadcast após 24 horas. Exclusões manuais avançadas exigem prévia e confirmação LIMPAR TUDO. Sessões, outros buckets e prefixes externos são preservados.',
      },
    };

    if (instanceId && !result.instances.some((item) => item.id === instanceId)) {
      throw new ManagerStorageError('Instância não encontrada para o relatório de armazenamento.', 404);
    }
    return result;
  }

  private prunePlans() {
    const now = Date.now();
    for (const [id, plan] of this.plans) {
      if (plan.expiresAt <= now) this.plans.delete(id);
    }
    while (this.plans.size > 32) {
      const first = this.plans.keys().next().value;
      if (!first) break;
      this.plans.delete(first);
    }
  }
}
