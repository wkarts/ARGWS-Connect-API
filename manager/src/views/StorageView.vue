<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AppIcon from '@/components/AppIcon.vue'
import AppModal from '@/components/AppModal.vue'
import AppShell from '@/layouts/AppShell.vue'
import PageHeader from '@/components/PageHeader.vue'
import PanelCard from '@/components/PanelCard.vue'
import { connect } from '@/services/connect'
import { friendlyError } from '@/services/errors'
import type { ManagerStorageOverview, StorageCleanupPolicy, StorageCleanupExecution, StorageCleanupRule } from '@/types/domain'

type StorageTab = 'overview' | 'resources' | 'instances' | 'policies' | 'history'
const tabs: Array<{ key: StorageTab; label: string }> = [
  { key: 'overview', label: 'Visão geral' },
  { key: 'resources', label: 'Por recurso' },
  { key: 'instances', label: 'Por instância' },
  { key: 'policies', label: 'Planos de limpeza' },
  { key: 'history', label: 'Execuções' },
]

const overview = ref<ManagerStorageOverview | null>(null)
const detail = ref<ManagerStorageOverview | null>(null)
const policy = ref<StorageCleanupPolicy | null>(null)
const policyDraft = ref<StorageCleanupPolicy | null>(null)
const history = ref<StorageCleanupExecution[]>([])
const historyTotal = ref(0)
const historyPage = ref(1)
const historyPageSize = ref(100)
const historyWindowUntil = ref('')
const historyLoading = ref(false)
const historyError = ref('')
const historyPages = computed(() => Math.max(1, Math.ceil(historyTotal.value / historyPageSize.value)))
const activeTab = ref<StorageTab>('overview')
const selectedInstance = ref('')
const selectedResource = ref('status-broadcast')
const olderThanDays = ref(1)
const loading = ref(false)
const detailLoading = ref(false)
const cleanupLoading = ref(false)
const policySaving = ref(false)
const error = ref('')
const feedback = ref('')
const progress = ref('')
const policyConfirmation = ref('')
const preview = ref<any>(null)
const confirmPhrase = ref('')
const modalOpen = ref(false)

const displayed = computed(() => detail.value || overview.value)
const selectedName = computed(() =>
  !selectedInstance.value ? 'Todas as instâncias' :
  (overview.value?.instances.find((item) => item.id === selectedInstance.value)?.name || selectedInstance.value),
)
const isAdvanced = computed(() => selectedResource.value !== 'status-broadcast')
const requiredPhrase = computed(() => isAdvanced.value ? 'LIMPAR TUDO' : 'LIMPAR STATUS')
const cleanupReady = computed(() => confirmPhrase.value.trim().toUpperCase() === requiredPhrase.value)
const totalMedia = computed(() => displayed.value?.databaseMediaCount || 0)
const storageResources = computed(() => displayed.value?.resources || [])
const policyRules = computed(() => policyDraft.value?.rules || [])

function bytes(value: unknown) {
  const size = Number(value || 0)
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)))
  return (size / (1024 ** index)).toFixed(index ? 1 : 0) + ' ' + units[index]
}
function percent(value: number, total: number) {
  if (!total || !Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, Math.round((value / total) * 100)))
}
function stamp(value: unknown) {
  if (!value) return '—'
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR')
}
function chooseResource(resource: string) {
  if (selectedResource.value !== resource) {
    olderThanDays.value = resource === 'status-broadcast' ? 1 : 0
  }
  selectedResource.value = resource
}

async function loadHistory(reset = false) {
  if (historyLoading.value) return
  historyLoading.value = true
  historyError.value = ''
  if (reset) { historyPage.value = 1; historyWindowUntil.value = '' }
  try {
    const result = await connect.storageExecutions({
      page: historyPage.value, limit: historyPageSize.value,
      ...(historyWindowUntil.value ? { until: historyWindowUntil.value } : {}),
    })
    history.value = result.items
    historyTotal.value = result.total
    historyWindowUntil.value = result.until
  } catch (cause) {
    historyError.value = friendlyError(cause, 'Não foi possível consultar as execuções.')
  } finally { historyLoading.value = false }
}
async function changeHistoryPage(next: number) {
  if (next < 1 || next > historyPages.value || historyLoading.value) return
  historyPage.value = next
  await loadHistory()
}
async function changeHistoryPageSize(value: number) {
  if (![25, 50, 100, 200].includes(value)) return
  historyPageSize.value = value
  await loadHistory(true)
}

async function reload() {
  loading.value = true
  error.value = ''
  try {
    overview.value = await connect.storageOverview()
    detail.value = selectedInstance.value ? await connect.storageOverview(selectedInstance.value) : null
    const newPolicy = await connect.storagePolicy().catch(() => null)
    if (newPolicy) {
      policy.value = newPolicy
      policyDraft.value = JSON.parse(JSON.stringify(newPolicy)) as StorageCleanupPolicy
    }
    await loadHistory(true)
  } catch (cause) {
    error.value = friendlyError(cause, 'Não foi possível consultar o armazenamento MinIO.')
  } finally {
    loading.value = false
  }
}

async function selectInstance(id: string) {
  selectedInstance.value = id
  detail.value = null
  if (!id) return
  detailLoading.value = true
  error.value = ''
  try {
    detail.value = await connect.storageOverview(id)
  } catch (cause) {
    error.value = friendlyError(cause, 'Não foi possível consultar a instância.')
  } finally {
    detailLoading.value = false
  }
}

async function prepareCleanup(resource = selectedResource.value) {
  chooseResource(resource)
  cleanupLoading.value = true
  error.value = ''
  feedback.value = ''
  try {
    preview.value = await connect.storageCleanupPreview({
      scope: selectedInstance.value ? 'instance' : 'global',
      ...(selectedInstance.value ? { instanceId: selectedInstance.value } : {}),
      resource,
      olderThanDays: Math.max(0, Math.min(3650, Number(olderThanDays.value) || 0)),
      limit: 100,
    })
    if (!preview.value.count) {
      feedback.value = 'Nenhum item elegível para os filtros selecionados.'
      return
    }
    modalOpen.value = true
    confirmPhrase.value = ''
  } catch (cause) {
    error.value = friendlyError(cause, 'Não foi possível preparar a prévia da limpeza.')
  } finally {
    cleanupLoading.value = false
  }
}

async function executeCleanup() {
  if (!preview.value?.planId || !cleanupReady.value) return
  cleanupLoading.value = true
  modalOpen.value = false
  error.value = ''
  feedback.value = ''
  let removed = 0
  let freed = 0
  let failed = 0
  let skipped = 0
  try {
    let current = preview.value
    const originalResource = selectedResource.value
    const params = {
      scope: selectedInstance.value ? 'instance' as const : 'global' as const,
      ...(selectedInstance.value ? { instanceId: selectedInstance.value } : {}),
      resource: originalResource,
      olderThanDays: Math.max(0, Math.min(3650, Number(olderThanDays.value) || 0)),
      limit: 100,
    }
    // A bounded batch never occupies one HTTP request for thousands of S3 operations.
    // After each batch the server creates a fresh, revalidated five-minute preview.
    for (let batch = 0; batch < 300 && current?.count; batch++) {
      progress.value = 'Executando lote ' + (batch + 1) + ' · ' + removed + ' item(ns) concluído(s)'
      const result = await connect.storageCleanup({
        planId: current.planId, confirm: true,
        ...(originalResource === 'status-broadcast' ? {} : { confirmation: 'LIMPAR TUDO' }),
      })
      removed += Number(result.removed || 0)
      freed += Number(result.freedBytes || 0)
      failed += Number(result.failed || 0)
      skipped += Number(result.skipped || 0)
      if (result.failed || result.skipped || !result.removed || current.remaining === 0) break
      current = await connect.storageCleanupPreview(params)
    }
    preview.value = null
    await reload()
    feedback.value = removed + ' item(ns) removido(s); ' + bytes(freed) + ' liberados.' +
      (failed || skipped ? ' Alguns itens foram preservados por falha ou alteração concorrente: ' +
        failed + ' falha(s) e ' + skipped + ' ignorado(s). Consulte o histórico.' : '')
  } catch (cause) {
    error.value = friendlyError(cause,
      'A execução foi interrompida. Os lotes confirmados foram registrados; atualize e simule novamente.')
    if (removed) feedback.value = removed + ' item(ns) concluído(s) antes da interrupção · ' + bytes(freed)
  } finally {
    progress.value = ''
    cleanupLoading.value = false
  }
}

function ensureRule(resource: string) {
  if (!policyDraft.value || policyDraft.value.rules.some((rule) => rule.resource === resource)) return
  policyDraft.value.rules.push({
    resource, enabled: false, retentionHours: 24, allowReferencedMedia: false,
  })
}
function removeRule(resource: string) {
  if (!policyDraft.value) return
  policyDraft.value.rules = policyDraft.value.rules.filter((rule) => rule.resource !== resource)
}
function ruleName(rule: StorageCleanupRule) {
  return overview.value?.resources.find((row) => row.key === rule.resource)?.label || rule.resource
}
async function savePolicy() {
  if (!policyDraft.value || policySaving.value) return
  policySaving.value = true
  error.value = ''
  feedback.value = ''
  try {
    const updated = await connect.saveStoragePolicy({
      ...policyDraft.value,
      confirmation: policyConfirmation.value.trim(),
    })
    policy.value = updated
    policyDraft.value = JSON.parse(JSON.stringify(updated)) as StorageCleanupPolicy
    policyConfirmation.value = ''
    feedback.value = 'Plano de retenção salvo. As próximas execuções seguirão a nova política.'
  } catch (cause) {
    error.value = friendlyError(cause, 'Não foi possível salvar o plano de retenção.')
  } finally {
    policySaving.value = false
  }
}

onMounted(reload)
</script>

<template>
  <AppShell>
    <PageHeader title="Armazenamento" description="Controle de mídias, integridade do MinIO e retenção por instância.">
      <span v-if="displayed" class="storage-timestamp">Atualizado {{ stamp(displayed.generatedAt) }}</span>
      <button class="btn ghost" :disabled="loading || cleanupLoading" @click="reload">
        <AppIcon name="refresh" :size="16" />{{ loading ? 'Atualizando…' : 'Atualizar' }}
      </button>
    </PageHeader>

    <div v-if="error" class="alert error">{{ error }}</div>
    <div v-if="feedback" class="alert success">{{ feedback }}</div>
    <div v-if="cleanupLoading && progress" class="storage-progress" role="status">
      <AppIcon name="refresh" :size="16" />{{ progress }}
    </div>
    <div v-if="loading && !displayed" class="cards-skeleton"></div>

    <template v-else-if="displayed">
      <div v-if="!displayed.enabled" class="storage-warning">
        <AppIcon name="warning" :size="18" />
        <div><strong>MinIO indisponível</strong><p>Verifique o S3 antes de executar varreduras ou exclusões.</p></div>
      </div>

      <section class="storage-command" aria-label="Controles de armazenamento">
        <div class="storage-scope">
          <label class="field">
            <span>Escopo de trabalho</span>
            <select class="select" :value="selectedInstance" :disabled="cleanupLoading" @change="selectInstance(($event.target as HTMLSelectElement).value)">
              <option value="">Bucket gerenciado · Todas as instâncias</option>
              <option v-for="item in overview?.instances || []" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>
          <div class="storage-scope-info">
            <AppIcon name="database" :size="17" />
            <div><strong>{{ selectedName }}</strong><small>{{ displayed.bucket || 'Bucket não configurado' }} · {{ displayed.managedPrefix }}</small></div>
          </div>
        </div>
        <div class="storage-actions">
          <button class="btn ghost" :disabled="cleanupLoading || !displayed.enabled" @click="activeTab = 'policies'">
            <AppIcon name="settings" :size="16" />Planos
          </button>
          <button class="btn danger" :disabled="cleanupLoading || detailLoading || !displayed.enabled || displayed.truncated" @click="prepareCleanup('all')">
            <AppIcon name="trash" :size="16" />Limpar tudo
          </button>
        </div>
      </section>

      <div class="storage-kpis">
        <div class="storage-kpi">
          <span class="storage-kpi-icon"><AppIcon name="database" :size="19" /></span>
          <small>Uso do escopo</small><strong>{{ bytes(displayed.totalBytes) }}</strong><span>{{ displayed.objectCount.toLocaleString('pt-BR') }} objetos</span>
        </div>
        <div class="storage-kpi">
          <span class="storage-kpi-icon cyan"><AppIcon name="folder" :size="19" /></span>
          <small>Mídia gerenciada</small><strong>{{ bytes(displayed.managedBytes) }}</strong><span>{{ totalMedia.toLocaleString('pt-BR') }} registros</span>
        </div>
        <div class="storage-kpi">
          <span class="storage-kpi-icon orange"><AppIcon name="warning" :size="19" /></span>
          <small>Sem referência no banco</small><strong>{{ bytes(displayed.untrackedBytes) }}</strong><span>{{ displayed.untrackedObjectCount }} objeto(s) no prefixo gerenciado</span>
        </div>
        <div class="storage-kpi">
          <span class="storage-kpi-icon green"><AppIcon name="check" :size="19" /></span>
          <small>Integridade</small><strong>{{ displayed.missingObjectCount }}</strong><span>referências sem objeto físico</span>
        </div>
      </div>

      <nav class="storage-tabs" aria-label="Navegação do armazenamento">
        <button v-for="tab in tabs" :key="tab.key" type="button" :class="['storage-tab', { active: activeTab === tab.key }]"
          :aria-current="activeTab === tab.key ? 'page' : undefined" @click="activeTab = tab.key">{{ tab.label }}</button>
      </nav>

      <div v-if="displayed.truncated" class="storage-warning">
        <AppIcon name="warning" :size="18" /><div><strong>Varredura incompleta</strong><p>O limite de segurança do inventário foi atingido. A exclusão está bloqueada até a leitura completa.</p></div>
      </div>

      <template v-if="activeTab === 'overview'">
        <div class="storage-columns">
          <PanelCard title="Distribuição por recurso" description="Volume de mídia por tipo de mensagem.">
            <div v-if="!storageResources.length" class="storage-empty">Nenhuma mídia registrada.</div>
            <div v-for="resource in storageResources.slice(0, 8)" :key="resource.key" class="storage-resource">
              <div class="storage-resource-title"><div><strong>{{ resource.label }}</strong><small>{{ resource.mediaCount }} registro(s) · {{ resource.objectCount }} objeto(s)</small></div><b>{{ bytes(resource.bytes) }}</b></div>
              <div class="storage-meter"><i :style="{ width: percent(resource.bytes, displayed.managedBytes) + '%' }"></i></div>
            </div>
            <button class="storage-more" @click="activeTab = 'resources'">Ver todos os recursos <AppIcon name="chevron" :size="14" /></button>
          </PanelCard>
          <PanelCard title="Retenção e proteção" description="A limpeza segura não interfere em mídias normais de mensagens.">
            <div class="storage-policy-status"><span class="storage-status-dot" :class="{ off: !policy?.enabled }"></span><div><strong>{{ policy?.enabled ? 'Plano automático ativo' : 'Plano automático desativado' }}</strong><small>Padrão de 24 horas para status/broadcast</small></div></div>
            <div class="storage-policy-stat"><span>Retenção de status</span><b>{{ policy?.statusRetentionHours || 24 }} horas</b></div>
            <div class="storage-policy-stat"><span>Periodicidade</span><b>{{ policy?.runEveryHours || 1 }} horas</b></div>
            <div class="storage-policy-stat"><span>Última execução</span><b>{{ stamp(policy?.lastRunAt) }}</b></div>
            <div class="storage-policy-stat"><span>Próxima execução</span><b>{{ stamp(policy?.nextRunAt) }}</b></div>
            <div class="storage-policy-stat"><span>Limpeza de órfãos</span><b>{{ policy?.orphanCleanupEnabled ? 'Habilitada' : 'Desativada' }}</b></div>
            <div class="storage-safety-note"><AppIcon name="shield" :size="18" /><p>Sessões, buckets externos e objetos fora do prefixo da aplicação nunca entram na limpeza. Mídias ainda referenciadas só podem ser excluídas por autorização explícita.</p></div>
            <button class="btn ghost full" @click="activeTab = 'policies'">Configurar política</button>
          </PanelCard>
        </div>
      </template>

      <template v-else-if="activeTab === 'resources'">
        <PanelCard title="Gerenciamento por recurso" description="Escolha um recurso para simular a exclusão por idade ou liberar o armazenamento manualmente.">
          <div class="storage-clean-controls">
            <label class="field"><span>Recurso</span><select class="select" v-model="selectedResource" @change="olderThanDays = selectedResource === 'status-broadcast' ? 1 : 0">
              <option value="status-broadcast">Status/broadcast</option><option value="all">Todos os recursos gerenciados</option>
              <option v-if="!selectedInstance" value="untracked">Objetos órfãos gerenciados</option>
              <option v-for="item in storageResources.filter((item) => item.key !== 'status-broadcast')" :key="item.key" :value="item.key">{{ item.label }}</option>
            </select></label>
            <label class="field"><span>Idade mínima (dias)</span><input type="number" min="0" max="3650" v-model.number="olderThanDays" /></label>
            <button class="btn primary" :disabled="cleanupLoading || displayed.truncated" @click="prepareCleanup()"><AppIcon name="search" :size="16" />Simular limpeza</button>
          </div>
          <div class="storage-resource-table">
            <div class="storage-resource-head"><span>Recurso</span><span>Objetos</span><span>Uso</span><span>Política</span><span>Ação</span></div>
            <div v-for="item in storageResources" :key="item.key" class="storage-resource-line">
              <strong>{{ item.label }}</strong><span>{{ item.objectCount }}</span><b>{{ bytes(item.bytes) }}</b>
              <span class="storage-rule-type">{{ item.key === 'status-broadcast' ? '24h · segura' : 'Manual / opt-in' }}</span>
              <button class="btn ghost compact" :disabled="cleanupLoading || displayed.truncated" @click="prepareCleanup(item.key)">Prévia</button>
            </div>
          </div>
        </PanelCard>
      </template>

      <template v-else-if="activeTab === 'instances'">
        <PanelCard title="Uso por instância" description="Visão individual por objeto, integridade e consumo.">
          <div v-if="detailLoading" class="storage-empty">Consultando instância…</div>
          <div v-else class="storage-instance-table">
            <div class="storage-instance-head"><span>Instância</span><span>Mídias</span><span>Objetos</span><span>Uso</span><span>Ausentes</span><span></span></div>
            <button v-for="item in overview?.instances || []" :key="item.id" class="storage-instance-row" @click="selectInstance(item.id)">
              <strong :title="item.name">{{ item.name }}</strong><span>{{ item.databaseMediaCount }}</span>
              <span>{{ item.objectCount }}</span><b>{{ bytes(item.bytes) }}</b><span>{{ item.missingObjectCount }}</span><AppIcon name="chevron" :size="16" />
            </button>
          </div>
        </PanelCard>
      </template>

      <template v-else-if="activeTab === 'policies'">
        <PanelCard title="Planos de limpeza" description="Configuração persistente. Retenção padrão de 24 horas. Exclusões de mídias referenciadas requerem consentimento explícito.">
          <div v-if="!policyDraft" class="storage-empty">Política indisponível: verifique a migração do banco e recarregue a tela.</div>
          <template v-else>
            <div class="storage-config-grid">
              <label class="storage-check"><input type="checkbox" v-model="policyDraft.enabled" /><span><strong>Limpeza automática</strong><small>Ativar plano e execução programada.</small></span></label>
              <label class="field"><span>Retenção do status (horas)</span><input type="number" min="24" max="87600" v-model.number="policyDraft.statusRetentionHours" /></label>
              <label class="field"><span>Executar a cada (horas)</span><input type="number" min="1" max="720" v-model.number="policyDraft.runEveryHours" /></label>
              <label class="storage-check"><input type="checkbox" v-model="policyDraft.orphanCleanupEnabled" /><span><strong>Excluir órfãos sem referência</strong><small>Somente dentro do prefixo gerenciado.</small></span></label>
              <label class="field"><span>Retenção de órfãos (horas)</span><input type="number" min="24" max="87600" v-model.number="policyDraft.orphanRetentionHours" /></label>
            </div>
            <h3 class="storage-subtitle">Regras específicas por recurso</h3>
            <p class="storage-help">Mídias de mensagens, áudios, vídeos, documentos e integrações não são apagadas automaticamente sem uma regra ativada e autorização de exclusão de mídias referenciadas.</p>
            <div class="storage-rule-selector">
              <button v-for="item in (overview?.resources || []).filter((item) => item.key !== 'status-broadcast' && !policyRules.some((rule) => rule.resource === item.key))"
                :key="item.key" class="btn ghost compact" @click="ensureRule(item.key)"><AppIcon name="plus" :size="13" />{{ item.label }}</button>
            </div>
            <div v-for="rule in policyRules" :key="rule.resource" class="storage-rule-editor">
              <strong>{{ ruleName(rule) }}</strong>
              <label class="storage-check"><input type="checkbox" v-model="rule.enabled" /><span>Ativo</span></label>
              <label class="field"><span>Retenção (horas)</span><input type="number" min="24" v-model.number="rule.retentionHours" /></label>
              <label class="storage-check"><input type="checkbox" v-model="rule.allowReferencedMedia" /><span>Excluir mídia referenciada</span></label>
              <button class="btn ghost compact" @click="removeRule(rule.resource)"><AppIcon name="trash" :size="14" /></button>
            </div>
            <div v-if="policyRules.some((rule) => rule.enabled && rule.allowReferencedMedia)" class="storage-warning">
              <AppIcon name="warning" :size="18" /><div><strong>Regra destrutiva habilitada</strong><p>Para salvar, digite ATIVAR EXCLUSAO AUTOMATICA. Mensagens e integrações poderão perder acesso aos seus arquivos físicos.</p>
              <input v-model="policyConfirmation" placeholder="ATIVAR EXCLUSAO AUTOMATICA" autocomplete="off" spellcheck="false" /></div>
            </div>
            <div class="storage-form-footer"><span>Alteração versionada para evitar sobrescrever políticas de outra sessão.</span><button class="btn primary" :disabled="policySaving || cleanupLoading" @click="savePolicy">{{ policySaving ? 'Salvando…' : 'Salvar plano' }}</button></div>
          </template>
        </PanelCard>
      </template>

      <template v-else-if="activeTab === 'history'">
        <PanelCard title="Histórico de execuções" description="Todos os lotes auditados nas últimas 24 horas, com paginação no servidor.">
          <div class="storage-history-controls">
            <span><strong>{{ historyTotal.toLocaleString('pt-BR') }}</strong> execuções nas últimas 24 horas</span>
            <label>Registros por página
              <select class="select" :value="historyPageSize" :disabled="historyLoading" @change="changeHistoryPageSize(Number(($event.target as HTMLSelectElement).value))">
                <option :value="25">25</option><option :value="50">50</option><option :value="100">100</option><option :value="200">200</option>
              </select>
            </label>
            <button class="btn ghost compact" :disabled="historyLoading" @click="loadHistory(true)">Atualizar execuções</button>
          </div>
          <p v-if="historyError" class="alert error" role="alert">{{ historyError }}</p>
          <div v-if="historyLoading" class="storage-empty">Consultando execuções…</div>
          <div v-else-if="!history.length" class="storage-empty">Nenhuma execução nas últimas 24 horas.</div>
          <div v-else class="storage-history-table">
            <div class="storage-history-head"><span>Data</span><span>Recurso</span><span>Escopo</span><span>Removidos</span><span>Liberado</span><span>Situação</span></div>
            <div v-for="item in history" :key="item.id" class="storage-history-row">
              <span>{{ stamp(item.createdAt) }}</span><strong>{{ item.resource === 'all' ? 'Todos os recursos' : item.resource }}</strong>
              <span>{{ item.scope === 'global' ? 'Global' : 'Instância' }}</span>
              <span>{{ item.removed }}/{{ item.requested }}</span><b>{{ bytes(item.freedBytes) }}</b>
              <span :class="['storage-state', item.status]">{{ item.status === 'completed' ? 'Concluída' : item.status === 'partial' ? 'Parcial' : 'Em andamento' }}</span>
            </div>
          </div>
          <nav class="storage-history-pagination" aria-label="Paginação das execuções">
            <button class="btn ghost compact" :disabled="historyLoading || historyPage <= 1" @click="changeHistoryPage(historyPage - 1)">Anterior</button>
            <span>Página {{ historyPage }} de {{ historyPages }}</span>
            <button class="btn ghost compact" :disabled="historyLoading || historyPage >= historyPages" @click="changeHistoryPage(historyPage + 1)">Próxima</button>
          </nav>
        </PanelCard>
      </template>
    </template>

    <AppModal v-if="modalOpen && preview" :open="modalOpen" :title="isAdvanced ? 'Confirmar exclusão avançada' : 'Confirmar limpeza de status'"
      subtitle="A prévia expira em cinco minutos. O servidor confere novamente cada referência." @close="modalOpen = false">
      <div class="storage-cleanup-modal">
        <div class="storage-warning"><AppIcon name="warning" :size="18" /><div><strong>{{ preview.count }} item(ns) · {{ bytes(preview.bytes) }}</strong>
          <p>{{ preview.warning }}</p><p v-if="preview.remaining">Esta é a prévia de um lote; há mais {{ preview.remaining }} item(ns) elegíveis para os próximos lotes.</p></div></div>
        <ul class="storage-preview-items">
          <li v-for="(item, index) in preview.candidates.slice(0, 7)" :key="item.mediaId || item.messageId || index">
            <strong>{{ item.instanceName }}</strong><small>{{ stamp(item.timestamp) }} · {{ bytes(item.bytes) }} · {{ item.resource }}</small>
          </li>
        </ul>
        <label class="field"><span>Digite {{ requiredPhrase }} para confirmar</span><input v-model="confirmPhrase" autocomplete="off" spellcheck="false" /></label>
      </div>
      <template #footer>
        <button class="btn ghost" :disabled="cleanupLoading" @click="modalOpen = false">Cancelar</button>
        <button class="btn danger" :disabled="cleanupLoading || !cleanupReady" @click="executeCleanup">
          <AppIcon name="trash" :size="15" />{{ cleanupLoading ? 'Executando…' : 'Executar limpeza' }}
        </button>
      </template>
    </AppModal>
  </AppShell>
</template>

<style scoped>
.storage-timestamp{color:var(--muted);font-size:11px;white-space:nowrap}
.storage-command{display:flex;align-items:flex-end;justify-content:space-between;gap:14px;margin:0 0 18px;padding:17px 20px;border:1px solid var(--border);background:var(--surface);border-radius:16px;box-shadow:var(--shadow)}
.storage-scope{display:flex;align-items:end;gap:20px;min-width:0;flex-wrap:wrap;flex:1}
.storage-scope>.field{flex:0 1 335px;min-width:min(100%,225px)}
.storage-scope-info{min-width:0;display:flex;align-items:center;gap:9px;color:var(--primary);padding-bottom:7px}
.storage-scope-info>div{display:grid;min-width:0;gap:3px}.storage-scope-info strong{color:var(--text);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.storage-scope-info small{color:var(--muted);font-size:10px;word-break:break-word}
.storage-actions{display:flex;gap:9px;flex-wrap:wrap}
.storage-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin-bottom:18px}
.storage-kpi{padding:18px 20px;min-width:0;background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:var(--shadow);display:grid;align-content:start;gap:6px}
.storage-kpi-icon{width:40px;height:40px;background:var(--primary-soft);color:var(--primary);border-radius:12px;display:grid;place-items:center;margin-bottom:6px}
.storage-kpi-icon.cyan{background:#ecfaff;color:#0891b2}.storage-kpi-icon.orange{background:var(--warning-soft);color:var(--warning)}.storage-kpi-icon.green{background:var(--success-soft);color:var(--success)}
.storage-kpi small{font-size:11px;color:var(--muted);font-weight:650}.storage-kpi strong{font-size:26px;line-height:1.2;letter-spacing:-.04em}.storage-kpi span:last-child{font-size:11px;color:var(--muted)}
.storage-tabs{display:flex;gap:5px;border-bottom:1px solid var(--border);margin:4px 0 18px;overflow:auto;scrollbar-width:thin}
.storage-tab{padding:12px 17px;white-space:nowrap;border:0;border-bottom:3px solid transparent;background:transparent;color:var(--muted);font-weight:700;font-size:12px;cursor:pointer}
.storage-tab:hover{color:var(--text)}.storage-tab.active{color:var(--primary);border-bottom-color:var(--primary)}
.storage-columns{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(310px,.8fr);gap:16px}
.storage-resource{padding:11px 0;border-bottom:1px solid var(--border)}.storage-resource-title{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.storage-resource-title>div{display:grid;gap:3px}.storage-resource-title strong{font-size:12px}.storage-resource-title small{font-size:10px;color:var(--muted)}.storage-resource-title b{white-space:nowrap;font-size:12px}
.storage-meter{height:7px;overflow:hidden;background:var(--surface-2);border-radius:30px;margin-top:9px}.storage-meter i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--primary),#85c5ff)}
.storage-more{border:0;background:transparent;color:var(--primary);display:flex;align-items:center;gap:4px;margin-top:13px;font-size:12px;font-weight:750;cursor:pointer}
.storage-policy-status{display:flex;align-items:center;gap:11px;padding:12px;background:var(--surface-2);border-radius:12px;margin-bottom:8px}
.storage-status-dot{width:12px;height:12px;border-radius:50%;background:var(--success);box-shadow:0 0 0 4px var(--success-soft)}.storage-status-dot.off{background:var(--muted);box-shadow:none}
.storage-policy-status>div{display:grid;gap:4px}.storage-policy-status strong{font-size:12px}.storage-policy-status small{font-size:10px;color:var(--muted)}
.storage-policy-stat{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid var(--border);font-size:11px}.storage-policy-stat span{color:var(--muted)}.storage-policy-stat b{text-align:right;overflow-wrap:anywhere}
.storage-safety-note{display:flex;align-items:flex-start;gap:10px;margin:16px 0;padding:13px;background:var(--primary-soft);color:var(--primary);border-radius:11px}.storage-safety-note p{font-size:11px;line-height:1.5;margin:0;color:var(--text)}
.storage-clean-controls{display:flex;flex-wrap:wrap;align-items:end;gap:12px;padding:13px;background:var(--surface-2);border-radius:12px;margin-bottom:16px}.storage-clean-controls .field{flex:1;min-width:155px}.storage-clean-controls .field:first-child{flex:2}.storage-clean-controls .btn{white-space:nowrap}
.storage-resource-table,.storage-instance-table,.storage-history-table{overflow-x:auto}
.storage-resource-head,.storage-resource-line{display:grid;grid-template-columns:minmax(170px,2fr) minmax(60px,.55fr) minmax(85px,.85fr) minmax(120px,1fr) 85px;gap:12px;align-items:center;min-width:620px}
.storage-resource-head,.storage-instance-head,.storage-history-head{color:var(--muted);font-size:10px;font-weight:700;background:var(--surface-2);padding:12px;border-radius:9px}
.storage-resource-line{border-bottom:1px solid var(--border);padding:11px 12px;font-size:11px}.storage-resource-line strong,.storage-resource-line b{font-size:12px}.storage-rule-type{color:var(--muted)}
.storage-instance-head,.storage-instance-row{display:grid;grid-template-columns:minmax(175px,2fr) minmax(65px,.7fr) minmax(65px,.7fr) minmax(90px,1fr) minmax(70px,.65fr) 24px;gap:12px;align-items:center;min-width:600px}
.storage-instance-row{width:100%;border:0;border-bottom:1px solid var(--border);padding:14px 12px;text-align:left;background:transparent;color:var(--text);font-size:11px;cursor:pointer}.storage-instance-row:hover{background:var(--primary-soft)}.storage-instance-row strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.storage-instance-row span{color:var(--muted)}.storage-instance-row svg{color:var(--primary)}
.storage-history-head,.storage-history-row{display:grid;grid-template-columns:1.5fr 1fr .7fr .7fr 1fr .85fr;gap:12px;align-items:center;min-width:650px}
.storage-history-row{padding:13px 12px;border-bottom:1px solid var(--border);font-size:11px}
.storage-history-controls,.storage-history-pagination{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:12px 0 16px;font-size:12px}
.storage-history-controls label{display:flex;align-items:center;gap:9px}.storage-history-controls select{width:90px}
.storage-history-pagination{justify-content:flex-end;padding-top:14px;border-top:1px solid var(--border)}.storage-history-row strong{overflow-wrap:anywhere}
.storage-state{display:inline-block;width:max-content;padding:4px 8px;border-radius:8px;background:var(--surface-2);color:var(--muted)}.storage-state.completed{background:var(--success-soft);color:var(--success)}.storage-state.partial{background:var(--warning-soft);color:var(--warning)}
.storage-config-grid{display:grid;grid-template-columns:repeat(3,minmax(170px,1fr));gap:15px;margin:8px 0 25px}
.storage-check{display:flex;align-items:center;gap:10px;padding:11px;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;cursor:pointer;font-size:11px}
.storage-check input{min-height:unset;width:17px;height:17px;flex:none;accent-color:var(--primary)}.storage-check>span{display:grid;gap:4px}.storage-check small{color:var(--muted);line-height:1.35}
.storage-subtitle{font-size:15px;margin:18px 0 6px}.storage-help{color:var(--muted);font-size:11px;line-height:1.5;margin:0 0 14px}
.storage-rule-selector{display:flex;flex-wrap:wrap;gap:7px;margin-bottom:16px}.storage-rule-editor{display:grid;grid-template-columns:minmax(100px,1fr) 105px 140px minmax(155px,1fr) 40px;gap:12px;align-items:end;border-top:1px solid var(--border);padding:13px 0}.storage-rule-editor>strong{align-self:center;font-size:12px}.storage-rule-editor .storage-check{align-self:end;min-height:40px}
.storage-form-footer{display:flex;justify-content:space-between;align-items:center;gap:16px;border-top:1px solid var(--border);padding-top:15px;margin-top:18px}.storage-form-footer span{color:var(--muted);font-size:11px}
.storage-empty{text-align:center;padding:28px 15px;color:var(--muted);font-size:12px}.storage-warning{display:flex;align-items:flex-start;gap:10px;padding:12px 14px;margin-bottom:14px;background:var(--warning-soft);border:1px solid color-mix(in srgb,var(--warning) 30%,var(--border));border-radius:12px;color:var(--warning)}.storage-warning>div{display:grid;gap:5px;flex:1}.storage-warning strong{font-size:12px}.storage-warning p{margin:0;color:var(--text);font-size:11px;line-height:1.5}.storage-warning input{min-width:0;width:100%}
.storage-progress{display:flex;align-items:center;gap:8px;padding:10px 13px;border-radius:10px;background:var(--primary-soft);color:var(--primary);font-size:12px;margin-bottom:14px}
.storage-cleanup-modal{display:grid;gap:14px}.storage-preview-items{max-height:170px;overflow:auto;list-style:none;margin:0;padding:0;display:grid;gap:6px}.storage-preview-items li{display:flex;align-items:center;justify-content:space-between;gap:9px;padding:8px 10px;background:var(--surface-2);border-radius:9px;font-size:11px}.storage-preview-items small{color:var(--muted)}
@media(max-width:1150px){.storage-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.storage-columns{grid-template-columns:1fr}.storage-config-grid{grid-template-columns:repeat(2,minmax(180px,1fr))}.storage-rule-editor{grid-template-columns:1fr 1fr 1fr}.storage-rule-editor>strong{grid-column:1/-1}}
@media(max-width:760px){.storage-command{flex-direction:column;align-items:stretch}.storage-actions{justify-content:flex-start}.storage-scope{align-items:stretch}.storage-scope>.field{flex:1;width:100%}.storage-scope-info{padding-bottom:0}.storage-config-grid{grid-template-columns:1fr 1fr}.storage-form-footer{flex-direction:column;align-items:stretch}.storage-form-footer .btn{width:100%}}
@media(max-width:540px){.storage-kpis{grid-template-columns:1fr 1fr;gap:9px}.storage-kpi{padding:13px}.storage-kpi strong{font-size:19px}.storage-kpi-icon{width:34px;height:34px}.storage-timestamp{display:none}.storage-config-grid{grid-template-columns:1fr}.storage-rule-editor{grid-template-columns:1fr 1fr}.storage-rule-editor .field{grid-column:1/-1}.storage-clean-controls .btn,.storage-actions .btn{flex:1}.storage-preview-items li{flex-direction:column;align-items:flex-start}}
</style>
