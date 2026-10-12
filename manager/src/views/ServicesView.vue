<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import AppShell from '@/layouts/AppShell.vue'
import PageHeader from '@/components/PageHeader.vue'
import PanelCard from '@/components/PanelCard.vue'
import AppModal from '@/components/AppModal.vue'
import AppIcon from '@/components/AppIcon.vue'
import { connect } from '@/services/connect'
import { friendlyError } from '@/services/errors'
import type { OptionalServiceItem } from '@/types/domain'

const items = ref<OptionalServiceItem[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const feedback = ref('')
const pending = ref<OptionalServiceItem | null>(null)
const nextEnabled = ref(false)
const deferUntilRestart = ref(false)
const sorted = computed(() => items.value)

function stateLabel(item: OptionalServiceItem) {
  if (item.pendingDisable) return 'Desativação agendada'
  if (item.status === 'unmanaged') return 'Controle da stack indisponível'
  if (item.status === 'degraded') return 'Iniciando ou com problemas'
  if (item.status === 'active') return item.kind === 'integration' ? 'Integração ativa' : 'Em execução'
  return item.kind === 'integration' ? 'Integração desativada' : 'Parado'
}

function canChange(item: OptionalServiceItem) {
  return item.manageable || (item.enabled && item.canSchedule)
}

async function reload() {
  loading.value = true
  error.value = ''
  try { items.value = await connect.optionalServices() }
  catch (cause) { error.value = friendlyError(cause, 'Não foi possível consultar os serviços.') }
  finally { loading.value = false }
}

function requestChange(item: OptionalServiceItem) {
  if (!canChange(item) || busy.value) return
  pending.value = item
  // Enabling a scheduled item cancels its pending shutdown.
  nextEnabled.value = !item.enabled || item.pendingDisable
  deferUntilRestart.value = item.enabled && !item.pendingDisable && item.usageCount > 0
}

async function confirmChange() {
  if (!pending.value || busy.value) return
  busy.value = true
  error.value = ''
  feedback.value = ''
  const scheduled = !nextEnabled.value && deferUntilRestart.value
  try {
    const updated = await connect.updateOptionalService(pending.value.id, {
      version: pending.value.version,
      enabled: nextEnabled.value,
      deferUntilRestart: scheduled,
    })
    pending.value = null
    await reload()
    feedback.value = updated.pendingDisable
      ? 'Desativação programada. O recurso permanecerá ativo até a próxima inicialização segura.'
      : 'Configuração atualizada.'
    // Refresh navigation and runtime feature flags only after an effective change.
    if (!scheduled) window.location.reload()
  } catch (cause) {
    error.value = friendlyError(cause, 'A operação não foi concluída. A configuração anterior foi preservada.')
    pending.value = null
    await reload()
  } finally { busy.value = false }
}

onMounted(reload)
</script>

<template>
  <AppShell>
    <PageHeader title="Serviços e Recursos" description="Controle recursos opcionais e preserve serviços em uso.">
      <button class="btn ghost" :disabled="loading || busy" @click="reload"><AppIcon name="refresh" :size="16" />Atualizar</button>
    </PageHeader>

    <div class="service-note">
      <AppIcon name="shield" :size="18" />
      <span>PostgreSQL e MySQL são serviços de infraestrutura e não podem ser interrompidos nesta tela. O controle Docker utiliza um serviço isolado na própria stack Compose, sem instalar agentes no Linux. Pusher e SQS funcionam dentro da API, sem containers próprios.</span>
    </div>
    <div v-if="feedback" class="alert success">{{ feedback }}</div>
    <div v-if="error" class="alert error">{{ error }}</div>
    <div v-if="loading" class="cards-skeleton"></div>
    <div v-else class="service-grid">
      <PanelCard v-for="item in sorted" :key="item.id" :title="item.title" :description="item.description">
        <div class="service-panel-body">
          <div class="service-status-line">
            <span :class="['service-indicator', item.pendingDisable ? 'scheduled' : item.status]"></span>
            <strong>{{ stateLabel(item) }}</strong>
            <span class="service-desired">{{ item.enabled ? 'Habilitado' : 'Desabilitado' }}</span>
          </div>
          <div class="service-usage">
            {{ item.usageCount }} {{ item.usageCount === 1 ? 'uso/vínculo encontrado' : 'usos/vínculos encontrados' }}
            <span>· {{ item.kind === 'integration' ? 'Integração interna' : 'Serviço Docker' }}</span>
          </div>
          <div v-if="item.components.length" class="service-components">
            <div v-for="component in item.components" :key="component.name">
              <span>{{ component.name }}</span><span>{{ component.health || component.state }}</span>
            </div>
          </div>
          <p v-for="warning in item.warnings" :key="warning" class="service-warning">{{ warning }}</p>
          <div class="service-actions">
            <button
              type="button"
              :class="['btn', item.enabled && !item.pendingDisable ? 'ghost' : 'primary']"
              :disabled="!canChange(item) || busy"
              @click="requestChange(item)"
            >{{ item.pendingDisable ? 'Cancelar agendamento' : !item.enabled ? 'Ativar serviço' : item.usageCount > 0 ? 'Programar desativação' : 'Desativar serviço' }}</button>
          </div>
        </div>
      </PanelCard>
    </div>

    <AppModal
      :open="pending !== null"
      :title="pending?.pendingDisable ? 'Cancelar desativação agendada' : nextEnabled ? 'Ativar recurso' : 'Desativar recurso'"
      :subtitle="pending?.title || ''"
      :dismissible="!busy"
      @close="pending=null"
    >
      <p v-if="pending?.pendingDisable">
        O recurso continuará habilitado e o agendamento será cancelado. Nenhuma instância ou configuração será excluída.
      </p>
      <p v-else-if="nextEnabled">
        {{ pending?.kind === 'container' ? 'O serviço e suas dependências serão iniciados no projeto Docker correspondente.' : 'A integração será habilitada na API.' }}
        Credenciais e configurações existentes serão preservadas.
      </p>
      <template v-else>
        <p v-if="pending?.usageCount">
          Este recurso possui {{ pending.usageCount }} {{ pending.usageCount === 1 ? 'uso ou vínculo' : 'usos ou vínculos' }}.
          O desligamento imediato é bloqueado para evitar interrupções. Programe a desativação para a próxima inicialização segura.
        </p>
        <p v-else>
          A desativação preserva instâncias, mensagens, volumes e credenciais. Você pode executar agora ou agendar para a próxima inicialização.
        </p>
        <label class="service-schedule">
          <input v-model="deferUntilRestart" type="checkbox" :disabled="Boolean(pending?.usageCount)" />
          <span>Desativar na próxima inicialização</span>
        </label>
      </template>
      <template #footer>
        <button type="button" class="btn ghost" :disabled="busy" @click="pending=null">Cancelar</button>
        <button type="button" class="btn primary" :disabled="busy" @click="confirmChange">{{ busy ? 'Executando…' : 'Confirmar' }}</button>
      </template>
    </AppModal>
  </AppShell>
</template>

<style scoped>
.service-note{display:flex;align-items:flex-start;gap:10px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.5;color:var(--muted)}
.service-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.service-panel-body{display:grid;gap:12px}
.service-status-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.service-desired{font-size:11px;color:var(--muted);margin-left:auto}
.service-indicator{height:8px;width:8px;border-radius:50%;background:var(--muted)}
.service-indicator.active{background:var(--success)}
.service-indicator.degraded,.service-indicator.scheduled{background:var(--warning)}
.service-usage{font-size:12px;color:var(--muted)}
.service-components{display:grid;gap:5px;font-size:11px}
.service-components>div{display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid var(--border);padding:5px 0}
.service-components>div span:first-child{overflow-wrap:anywhere}
.service-components>div span:last-child{color:var(--muted)}
.service-warning{font-size:12px;color:var(--muted);margin:0}
.service-actions{display:flex;justify-content:flex-end;margin-top:4px}
.service-schedule{display:flex;align-items:center;gap:10px;margin:12px 0;font-size:13px}
@media(max-width:860px){.service-grid{grid-template-columns:1fr}}
</style>
