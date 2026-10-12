import { createRouter, createWebHistory } from 'vue-router'
import { appBasePath, featureEnabled, runtime } from '@/config/runtime'
import { useSessionStore } from '@/stores/session'
import { connect } from '@/services/connect'
import { findHubPath, isFindHub } from '@/services/findhub-channel'

const routes = [
  { path: '/findhub', component: () => import('@/views/findhub/FindHubAccountsView.vue'), meta: { permission: 'instances.read', channel: 'findhub' } },
  { path: '/findhub/:id/:section(conta|dispositivos|mapa|configuracao|historico|integracoes|protocol-lab|eventos)?', component: () => import('@/views/FindHubView.vue'), meta: { permission: 'instances.read', channel: 'findhub' } },
  { path: '/servicos', component: () => import('@/views/ServicesView.vue'), meta: { permission: 'audit.read', feature: 'settings' } },
  { path: '/traccar', component: () => import('@/views/TraccarView.vue'), meta: { permission: 'instances.read', feature: 'traccar' } },
  { path: '/armazenamento', component: () => import('@/views/StorageView.vue'), meta: { permission: 'audit.read', feature: 'storage' } },
  { path: '/transcricoes', component: () => import('@/views/TranscriptionsView.vue'), meta: { permission: 'audit.read', feature: 'transcription' } },
  { path: '/login', component: () => import('@/views/auth/LoginView.vue'), meta: { public: true } },
  { path: '/primeiro-acesso', component: () => import('@/views/auth/SetupView.vue'), meta: { public: true, feature: 'users' } },
  { path: '/confirmacao', component: () => import('@/views/auth/VerifyView.vue'), meta: { public: true, feature: 'security' } },
  { path: '/', component: () => import('@/views/DashboardView.vue') },
  { path: '/instancias', component: () => import('@/views/InstancesView.vue'), meta: { permission: 'instances.read' } },
  { path: '/status', component: () => import('@/views/StatusesView.vue'), meta: { permission: 'messages.read' } },
  { path: '/instancias/:id', component: () => import('@/views/InstanceView.vue'), meta: { permission: 'instances.read' } },
  { path: '/instancias/:id/findhub', redirect: (to: any) => findHubPath(String(to.params.id)), meta: { permission: 'instances.read' } },
  { path: '/instancias/:id/integracoes', component: () => import('@/views/IntegrationsView.vue'), meta: { permission: 'instances.read' } },
  { path: '/instancias/:id/integracoes/:key', component: () => import('@/views/IntegrationDetailView.vue'), meta: { permission: 'instances.read' } },
  { path: '/instancias/:id/modelos', component: () => import('@/views/LocalTemplatesView.vue'), meta: { permission: 'instances.read' } },
  { path: '/instancias/:id/configuracao', component: () => import('@/views/InstanceConfigView.vue'), meta: { permission: 'instances.read' } },
  { path: '/integracoes', component: () => import('@/views/IntegrationsView.vue'), meta: { permission: 'instances.read' } },
  { path: '/canais', component: () => import('@/views/ChannelsView.vue'), meta: { permission: 'instances.read' } },
  { path: '/conversas', component: () => import('@/views/ConversationsView.vue'), meta: { permission: 'messages.read', feature: 'conversations' } },
  { path: '/mensagens', component: () => import('@/views/MessagesView.vue'), meta: { permission: 'messages.read', feature: 'messages' } },
  { path: '/contatos', component: () => import('@/views/ContactsView.vue'), meta: { permission: 'messages.read', feature: 'contacts' } },
  { path: '/chamadas', component: () => import('@/views/VoiceView.vue'), meta: { permission: 'pbx.read', feature: 'voice' } },
  { path: '/ramais', component: () => import('@/views/VoiceExtensionsView.vue'), meta: { permission: 'pbx.read', feature: 'voiceExtensions' } },
  { path: '/filas', component: () => import('@/views/VoiceQueuesView.vue'), meta: { permission: 'pbx.read', feature: 'voiceQueues' } },
  { path: '/fluxos', component: () => import('@/views/FlowsView.vue'), meta: { permission: 'studio.read', feature: 'flows' } },
  { path: '/automacoes', component: () => import('@/views/AutomationsView.vue'), meta: { permission: 'studio.read', feature: 'automations' } },
  { path: '/usuarios', component: () => import('@/views/UsersView.vue'), meta: { permission: 'users.read', feature: 'users' } },
  { path: '/permissoes', component: () => import('@/views/PermissionsView.vue'), meta: { permission: 'users.read', feature: 'permissions' } },
  { path: '/auditoria', component: () => import('@/views/AuditView.vue'), meta: { permission: 'audit.read', feature: 'audit' } },
  { path: '/seguranca', component: () => import('@/views/SecurityView.vue'), meta: { feature: 'security' } },
  { path: '/documentacao', component: () => import('@/views/DocumentationView.vue'), meta: { feature: 'docs' } },
  { path: '/saude', component: () => import('@/views/HealthView.vue') },
  { path: '/diagnostico', component: () => import('@/views/DiagnosticsView.vue'), meta: { permission: 'audit.read' } },
  { path: '/atualizacoes', component: () => import('@/views/UpdatesView.vue'), meta: { feature: 'updates' } },
  { path: '/configuracoes', component: () => import('@/views/SettingsView.vue'), meta: { feature: 'settings' } },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

const router = createRouter({ history: createWebHistory(appBasePath()), routes })
router.beforeEach(async (to) => {
  const session = useSessionStore()
  const feature = to.meta.feature as string | undefined
  if (feature && !featureEnabled(feature, false)) return '/'

  if (to.meta.public) {
    if (runtime.authMode === 'access-code' && ['/primeiro-acesso', '/confirmacao'].includes(to.path)) return '/login'
    if (to.path === '/confirmacao') return true
    const ok = await session.restore()
    if (ok) return '/'
    return true
  }

  const ok = await session.restore()
  if (!ok) return '/login'
  if (session.security?.enrollmentRequired && featureEnabled('security', false) && to.path !== '/seguranca') return '/seguranca'
  const permission = to.meta.permission as string | undefined
  if (permission && !session.hasPermission(permission)) return '/'
  const scopedId = String(to.params?.id || to.query?.instance || '')
  if (scopedId && (to.path.startsWith('/instancias/') || to.path.startsWith('/findhub/') || to.path === '/integracoes')) {
    try {
      const instance = await connect.connection(scopedId)
      if (isFindHub(instance) && to.meta.channel !== 'findhub') {
        const section = to.path.includes('/configuracao') ? 'configuracao' : to.path.includes('/integracoes') ? 'integracoes' : 'conta'
        return { path: findHubPath(scopedId, section), replace: true }
      }
      if (!isFindHub(instance) && to.meta.channel === 'findhub') return { path: '/findhub', replace: true }
    } catch { return { path: '/instancias', replace: true } }
  }
  return true
})
export default router
