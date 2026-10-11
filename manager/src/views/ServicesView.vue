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
const pending = ref<OptionalServiceItem | null>(null)
const nextEnabled = ref(false)

const sorted = computed(() => items.value)
function stateLabel(item: OptionalServiceItem) {
  if (item.status === 'unmanaged') return 'Controlador não instalado'
  if (item.status === 'degraded') return 'Inicializando ou degradado'
  if (item.status === 'active') return 'Em execução'
  return 'Parado'
}
async function reload() {
  loading.value = true
  error.value = ''
  try { items.value = await connect.optionalServices() }
  catch (cause) { error.value = friendlyError(cause, 'Não foi possível consultar os serviços.') }
  finally { loading.value = false }
}
function requestChange(item: OptionalServiceItem) {
  if (!item.manageable || busy.value) return
  pending.value = item
  nextEnabled.value = !item.enabled
}
async function confirmChange() {
  if (!pending.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await connect.updateOptionalService(pending.value.id, {
      version: pending.value.version,
      enabled: nextEnabled.value,
      confirmImpact: true,
    })
    pending.value = null
    await reload()
    // Rebuild feature-gated navigation from the server's persisted policy.
    window.location.reload()
  } catch (cause) {
    error.value = friendlyError(cause, 'A operação não foi concluída. O estado anterior foi preservado.')
    pending.value = null
    await reload()
  } finally { busy.value = false }
}
onMounted(reload)
</script>

<template>
  <AppShell>
    <PageHeader title="Serviços e Recursos" description="Gerencie serviços opcionais sem editar manualmente o ambiente da stack.">
      <button class="btn ghost" :disabled="loading || busy" @click="reload"><AppIcon name="refresh" :size="16" />Atualizar</button>
    </PageHeader>

    <div class="service-note">
      <AppIcon name="shield" :size="18" />
      <span>O controle Docker é executado por um agente restrito instalado no host, nunca pelo navegador. O Manager não recebe acesso ao Docker nem edita volumes ou credenciais.</span>
    </div>
    <div v-if="error" class="alert error">{{ error }}</div>
    <div v-if="loading" class="cards-skeleton"></div>
    <div v-else class="service-grid">
      <PanelCard v-for="item in sorted" :key="item.id" :title="item.title" :description="item.description">
        <div class="service-panel-body">
          <div class="service-status-line">
            <span :class="['service-indicator', item.status]"></span>
            <strong>{{ stateLabel(item) }}</strong>
            <span class="service-desired">{{ item.enabled ? 'Habilitado na configuração' : 'Desabilitado na configuração' }}</span>
          </div>
          <div v-if="item.components.length" class="service-components">
            <div v-for="component in item.components" :key="component.name">
              <span>{{ component.name }}</span>
              <span>{{ component.health || component.state }}</span>
            </div>
          </div>
          <p v-for="warning in item.warnings" :key="warning" class="service-warning">{{ warning }}</p>
          <div class="service-actions">
            <button
              type="button"
              :class="['btn', item.enabled ? 'ghost' : 'primary']"
              :disabled="!item.manageable || busy"
              @click="requestChange(item)"
            >{{ item.enabled ? 'Desativar serviço' : 'Ativar serviço' }}</button>
          </div>
        </div>
      </PanelCard>
    </div>
    <AppModal
      :open="pending !== null"
      :title="nextEnabled ? 'Ativar serviço' : 'Desativar serviço'"
      :subtitle="pending?.title || ''"
      @close="pending=null"
    >
      <p v-if="nextEnabled">
        O serviço e suas dependências serão iniciados somente neste projeto Docker. O processo aguarda as verificações disponíveis e preserva configurações e dados.
      </p>
      <p v-else>
        Novos trabalhos serão suspensos. Os containers opcionais serão parados de forma coordenada, sem excluir volumes, mensagens, históricos ou credenciais. Integrações vinculadas podem ficar indisponíveis até a reativação.
      </p>
      <template #footer>
        <button type="button" class="btn ghost" :disabled="busy" @click="pending=null">Cancelar</button>
        <button type="button" class="btn primary" :disabled="busy" @click="confirmChange">{{ busy ? 'Executando…' : 'Confirmar alteração' }}</button>
      </template>
    </AppModal>
  </AppShell>
</template>

<style scoped>
.service-note{display:flex;align-items:flex-start;gap:10px;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.5;color:var(--muted)}
.service-note svg{flex:none}
.service-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.service-panel-body{display:grid;gap:12px}
.service-status-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.service-desired{font-size:11px;color:var(--muted);margin-left:auto}
.service-indicator{height:8px;width:8px;border-radius:50%;background:var(--muted)}
.service-indicator.active{background:var(--success)}
.service-indicator.degraded{background:var(--warning)}
.service-indicator.inactive{background:var(--muted)}
.service-components{display:grid;gap:5px;font-size:11px}
.service-components>div{display:flex;justify-content:space-between;gap:10px;border-bottom:1px solid var(--border);padding:5px 0}
.service-components>div span:first-child{overflow-wrap:anywhere}
.service-components>div span:last-child{color:var(--muted)}
.service-warning{font-size:12px;color:var(--muted);margin:0}
.service-actions{display:flex;justify-content:flex-end;margin-top:4px}
@media(max-width:860px){.service-grid{grid-template-columns:1fr}}
</style>
