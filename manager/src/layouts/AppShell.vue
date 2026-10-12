<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import BrandMark from '@/components/BrandMark.vue'
import AppIcon from '@/components/AppIcon.vue'
import { useSessionStore } from '@/stores/session'
import { useUiStore } from '@/stores/ui'
import { applicationVersionLabel, featureEnabled } from '@/config/runtime'

const route = useRoute(), router = useRouter(), session = useSessionStore(), ui = useUiStore()
const sidebarNav = ref<HTMLElement | null>(null)
let restoringSidebarScroll = false

function restoreSidebarScroll() {
  const nav = sidebarNav.value
  if (!nav) return
  restoringSidebarScroll = true
  const scrollTop = ui.sidebarScrollTop
  nav.scrollTop = scrollTop
  requestAnimationFrame(() => {
    nav.scrollTop = scrollTop
    requestAnimationFrame(() => {
      nav.scrollTop = scrollTop
      restoringSidebarScroll = false
    })
  })
}

function rememberSidebarScroll(event: Event) {
  if (restoringSidebarScroll) return
  const nav = event.currentTarget as HTMLElement | null
  if (nav) ui.rememberSidebarScrollTop(nav.scrollTop)
}

function handleSidebarClick(event: MouseEvent) {
  // Pointer navigation should not leave focus on the link that is recreated
  // by the next view; Chromium would otherwise scroll the new sidebar to it.
  if (event.detail > 0 && event.currentTarget instanceof HTMLElement) event.currentTarget.blur()
  ui.closeSidebar()
}

onMounted(() => { ui.applyTheme(); restoreSidebarScroll() })
const props = defineProps<{ navigationGroups?: Array<{ title: string; items: Array<{ label: string; to: string; icon: string; permission?: string; feature?: string }> }> }>()
const groups = [
  { title: 'PRINCIPAL', items: [{ label:'Visão Geral', to:'/', icon:'home' }] },
  { title: 'COMUNICAÇÃO', items: [
    { label:'Instâncias', to:'/instancias', icon:'radio', permission:'instances.read' },
    { label:'Canais', to:'/canais', icon:'channels', permission:'instances.read' },
    { label:'Conversas', to:'/conversas', icon:'chat', permission:'messages.read', feature:'conversations' },
    { label:'Mensagens', to:'/mensagens', icon:'mail', permission:'messages.read', feature:'messages' },
    { label:'Status', to:'/status', icon:'radio', permission:'messages.read' },
    { label:'Contatos', to:'/contatos', icon:'users', permission:'messages.read', feature:'contacts' },
  ]},
  { title: 'LOCALIZAÇÃO', items: [
    { label:'Google Find Hub', to:'/findhub', icon:'location', permission:'instances.read' },
    { label:'Traccar', to:'/traccar', icon:'fleet', permission:'instances.read', feature:'traccar' },
  ] },
  { title: 'VOZ', items: [
    { label:'Chamadas', to:'/chamadas', icon:'phone', permission:'pbx.read', feature:'voice' },
    { label:'Ramais', to:'/ramais', icon:'hash', permission:'pbx.read', feature:'voiceExtensions' },
    { label:'Filas', to:'/filas', icon:'list', permission:'pbx.read', feature:'voiceQueues' },
  ]},
  { title: 'AUTOMAÇÃO', items: [
    { label:'Integrações', to:'/integracoes', icon:'workflow', permission:'instances.read' },
    { label:'Fluxos', to:'/fluxos', icon:'workflow', permission:'studio.read', feature:'flows' },
    { label:'Automações', to:'/automacoes', icon:'automation', permission:'studio.read', feature:'automations' },
  ]},
  { title: 'ADMINISTRAÇÃO', items: [
    { label:'Usuários', to:'/usuarios', icon:'users', permission:'users.read', feature:'users' },
    { label:'Permissões', to:'/permissoes', icon:'key', permission:'users.read', feature:'permissions' },
    { label:'Auditoria', to:'/auditoria', icon:'audit', permission:'audit.read', feature:'audit' },
    { label:'Segurança da conta', to:'/seguranca', icon:'shield', feature:'security' },
  ]},
  { title: 'SISTEMA', items: [
    { label:'Documentação', to:'/documentacao', icon:'list', feature:'docs' },
    { label:'Saúde', to:'/saude', icon:'heart' },
    { label:'Diagnóstico', to:'/diagnostico', icon:'audit', permission:'audit.read' },
    { label:'Serviços e Recursos', to:'/servicos', icon:'settings', permission:'audit.read', feature:'settings' },
    { label:'Armazenamento', to:'/armazenamento', icon:'database', permission:'audit.read', feature:'storage' },
    { label:'Transcrição de áudio', to:'/transcricoes', icon:'mic', permission:'audit.read', feature:'transcription' },
    { label:'Atualizações', to:'/atualizacoes', icon:'refresh', feature:'updates' },
    { label:'Configurações', to:'/configuracoes', icon:'settings', feature:'settings' },
  ]},
]
const visibleGroups = computed(() => (props.navigationGroups || groups)
  .map(g => ({...g, items:g.items.filter((i:any)=>(!i.permission || session.hasPermission(i.permission)) && (!i.feature || featureEnabled(i.feature, false)))}))
  .filter(g=>g.items.length))
async function logout(){ await session.logout(); router.push('/login') }
</script>
<template>
  <div class="app-shell" :class="{ 'sidebar-open': ui.sidebarOpen }">
    <aside class="sidebar">
      <RouterLink to="/" class="sidebar-brand" @click="ui.closeSidebar"><BrandMark :inverse="true" /></RouterLink>
      <nav ref="sidebarNav" class="sidebar-nav" @scroll="rememberSidebarScroll">
        <section v-for="group in visibleGroups" :key="group.title" class="nav-group">
          <h4>{{ group.title }}</h4>
          <RouterLink v-for="item in group.items" :key="item.to" :to="item.to" class="nav-link" @click="handleSidebarClick"><AppIcon :name="item.icon" :size="18"/><span>{{ item.label }}</span></RouterLink>
        </section>
      </nav>
      <div class="sidebar-version" aria-label="Versão instalada">Connect|API <strong>{{ applicationVersionLabel() }}</strong></div>
    </aside>
    <button class="sidebar-scrim" aria-label="Fechar menu" @click="ui.closeSidebar"></button>
    <div class="workspace">
      <header class="topbar">
        <button class="icon-button mobile-only" @click="ui.toggleSidebar"><AppIcon name="list" /></button>
        <div class="top-search"><AppIcon name="search" :size="18"/><input v-model="ui.query" placeholder="Buscar no sistema..." /></div>
        <div class="top-actions">
          <button class="icon-button" aria-label="Notificações"><AppIcon name="bell" /></button>
          <button class="icon-button" :aria-label="ui.theme === 'dark' ? 'Usar modo claro' : 'Usar modo escuro'" @click="ui.toggleTheme"><AppIcon :name="ui.theme === 'dark' ? 'sun' : 'moon'" /></button>
          <div class="profile-block"><span class="avatar">{{ session.account?.name?.slice(0,1)?.toUpperCase() || 'A' }}</span><div><strong>{{ session.account?.name || 'Administrador' }}</strong><small>{{ session.account?.roleLabel || 'Administração' }}</small></div></div>
          <button class="btn ghost compact" @click="logout">Sair</button>
        </div>
      </header>
      <main class="content"><slot /></main>
    </div>
  </div>
</template>
<style scoped>
.sidebar{display:flex;flex-direction:column;overflow:hidden}
.sidebar-nav{flex:1;overflow:auto;scrollbar-width:thin;scrollbar-color:transparent transparent;scrollbar-gutter:stable}
.sidebar-nav:hover,.sidebar-nav:focus-within{scrollbar-color:rgba(140,165,190,.24) transparent}
.sidebar-nav::-webkit-scrollbar{width:4px;height:4px}
.sidebar-nav::-webkit-scrollbar-track{background:transparent}
.sidebar-nav::-webkit-scrollbar-thumb{background:transparent;border-radius:8px}
.sidebar-nav:hover::-webkit-scrollbar-thumb,.sidebar-nav:focus-within::-webkit-scrollbar-thumb{background:rgba(140,165,190,.24)}
@media(forced-colors:active){.sidebar-nav{scrollbar-color:auto;scrollbar-width:auto}}

.sidebar-version{flex:0 0 auto;padding:12px 16px 14px;border-top:1px solid rgba(255,255,255,.08);background:var(--sidebar-2);color:#89a2bf;text-align:center;font-size:11px;letter-spacing:.01em}
.sidebar-version strong{color:#c8d7e8;font-weight:700}
</style>
