import { featureEnabled, runtime } from '@/config/runtime'
import { parseRetryAfterSeconds } from './retry-after'
import { whatsappDestination } from './whatsapp-destination'
import * as normalize from './normalizers'
import { integrationDefinitions } from './integration-definitions'
import { VoiceMediaSession, type VoiceMediaCallbacks } from './voice-media'
import type { CallCapabilities, VideoMediaCallbacks, VideoMediaPreparation } from './video-media'
import type {
  AuditItem,
  ConnectionItem,
  DictationAccepted,
  ContactItem,
  Conversation,
  IntegrationKey,
  IntegrationSummary,
  InstanceConfigKey,
  ManagerEmbeddingSettings,
  ManagerStorageOverview,
  TranscriptionJob,
  Message,
  Overview,
  ProviderMigrationResult,
  Session,
  UserItem,
  WhatsAppCall,
  WhatsAppProvider,
} from '@/types/domain'

const ACCESS_STORAGE_KEY = 'connect_access_code'
// Direct API access is memory-only; never persist a privileged key in Web Storage.
let accessCode = ''
try {
  sessionStorage.removeItem(ACCESS_STORAGE_KEY)
  localStorage.removeItem(ACCESS_STORAGE_KEY)
} catch { /* Storage can be unavailable in restricted browsers. */ }
let instanceCache = new Map<string, any>()
let instanceCacheItems: any[] = []
let instanceCacheFetchedAt = 0
let instanceCachePromise: Promise<any[]> | null = null
const INSTANCE_CACHE_TTL_MS = 5_000

class CurrentApiError extends Error {
  status: number
  data: unknown
  retryAfterSeconds: number
  constructor(message: string, status = 0, data: unknown = null, retryAfterSeconds = 0) {
    super(message)
    this.name = 'CurrentApiError'
    this.status = status
    this.data = data
    this.retryAfterSeconds = retryAfterSeconds
  }
}

function messageFrom(data: any, fallback: string) {
  const value = data?.response?.message ?? data?.message ?? data?.error ?? fallback
  return Array.isArray(value) ? value.join(', ') : String(value || fallback || 'Não foi possível concluir a operação.')
}

function saveAccess(value: string) {
  accessCode = String(value || '').trim()

}

export function clearCurrentAccess() {
  saveAccess('')
  instanceCache.clear()
  instanceCacheItems = []
  instanceCacheFetchedAt = 0
  instanceCachePromise = null
}

export function hasCurrentAccess() {
  return Boolean(accessCode)
}

// Read the validated login credential at request time; never cache or persist it.
export function getCurrentAccessCode(): string {
  return accessCode
}

async function api<T>(path: string, options: {
  method?: string
  data?: unknown
  params?: Record<string, unknown>
  headers?: Record<string, string>
  token?: string
  timeout?: number
} = {}): Promise<T> {
  const method = options.method || 'GET'
  const url = new URL(`${runtime.apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`)
  Object.entries(options.params || {}).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== '') url.searchParams.set(key, String(value))
  })
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), options.timeout || runtime.requestTimeoutMs)
  const isMultipart = typeof FormData !== 'undefined' && options.data instanceof FormData
  try {
    const response = await fetch(url, {
      method,
      credentials: 'same-origin',
      signal: controller.signal,
      headers: {
        ...(options.data !== undefined && !isMultipart ? { 'content-type': 'application/json' } : {}),
        ...(options.token || accessCode ? { apikey: options.token || accessCode } : {}),
        ...options.headers,
      },
      body: options.data !== undefined ? (isMultipart ? options.data as FormData : JSON.stringify(options.data)) : undefined,
    })
    const text = await response.text()
    let payload: any = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = text }
    if (!response.ok) throw new CurrentApiError(messageFrom(payload, response.statusText), response.status, payload,
      parseRetryAfterSeconds(response.headers.get('Retry-After')))
    return payload as T
  } finally {
    clearTimeout(timer)
  }
}

function syntheticSession(): Session {
  return {
    account: { id: 'local-admin', name: 'Administrador', email: '', roleLabel: 'Administração', active: true },
    permissions: ['*'],
    csrf: '',
    security: { enabled: false, required: false, enrollmentRequired: false, recoveryRemaining: 0, lastVerifiedAt: null },
  }
}

async function root() {
  return api<any>('/', { token: '' })
}

function instanceId(item: any) {
  return String(item?.id || item?.instanceId || item?.name || item?.instanceName || '')
}

function rememberInstances(items: any[]) {
  const next = new Map<string, any>()
  for (const item of items) {
    const id = instanceId(item)
    if (id) next.set(id, item)
    if (item?.name) next.set(String(item.name), item)
    if (item?.instanceName) next.set(String(item.instanceName), item)
  }
  instanceCache = next
  instanceCacheItems = items
  instanceCacheFetchedAt = Date.now()
  return items
}

async function rawInstances(force = false) {
  if (!force && instanceCacheFetchedAt && Date.now() - instanceCacheFetchedAt < INSTANCE_CACHE_TTL_MS) {
    return instanceCacheItems
  }
  if (!force && instanceCachePromise) return instanceCachePromise

  const pending = api<any>('/instance/fetchInstances').then((data) => {
    const items = Array.isArray(data) ? data : data ? [data] : []
    return rememberInstances(items)
  })
  instanceCachePromise = pending
  try {
    return await pending
  } finally {
    if (instanceCachePromise === pending) instanceCachePromise = null
  }
}

async function rawInstance(ref: string, refresh = false) {
  if (!refresh) {
    const cached = instanceCache.get(ref)
    if (cached) return cached
  }
  const items = await rawInstances(refresh)
  return items.find((item) => instanceId(item) === ref || item?.name === ref || item?.instanceName === ref) || null
}

function publicInstance(item: any) {
  if (!item) return null
  const { token: _token, ...safe } = item
  const provider = normalize.normalizeProvider(item.integration || item.provider)
  return {
    ...safe,
    provider,
    providerLabel: normalize.providerLabel(provider),
    capabilities: normalize.providerCapabilities(provider),
  }
}

async function downloadCurrentFile(response: Response, fallbackName: string, errorMessage: string) {
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new CurrentApiError(text || errorMessage, response.status)
  }
  const disposition = response.headers.get('content-disposition') || ''
  const fileName = disposition.match(/filename="([^"]+)"/i)?.[1] || fallbackName
  const url = URL.createObjectURL(await response.blob())
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

async function withInstance<T>(ref: string, fn: (item: any, name: string, token: string) => Promise<T>, refresh = false) {
  const item = await rawInstance(ref, refresh)
  if (!item) throw new CurrentApiError('Instância não encontrada.', 404)
  const name = String(item.name || item.instanceName || ref)
  const token = String(item.token || '')
  return fn(item, name, token)
}

function statusForm(data: any, file?: File, number?: string) {
  const form = new FormData()
  if (number) form.append('number', number)
  for (const key of ['type', 'content', 'caption', 'backgroundColor', 'font']) {
    const value = data?.[key]
    if (value !== undefined && value !== null && value !== '') form.append(key, String(value))
  }
  if (data?.allContacts !== undefined) form.append('allContacts', String(Boolean(data.allContacts)))
  if (Array.isArray(data?.statusJidList) && data.statusJidList.length) {
    form.append('statusJidList', JSON.stringify(data.statusJidList))
  }
  if (file) form.append('file', file, file.name)
  return form
}

function integrationId(item: any, key: IntegrationKey) {
  return String(
    item?.id ||
    item?.[`${key}Id`] ||
    item?.openaiBotId ||
    item?.typebotId ||
    item?.difyId ||
    item?.n8nId ||
    item?.connectAIId ||
    item?.connectBotId ||
    item?.flowiseId ||
    '',
  )
}

function listFrom(value: any): any[] {
  if (Array.isArray(value)) return value
  if (Array.isArray(value?.records)) return value.records
  if (Array.isArray(value?.data)) return value.data
  return value ? [value] : []
}

function integrationPayload(key: IntegrationKey, data: any) {
  const payload = { ...(data || {}) }
  // The uploaded backend currently persists `basicAuthPass` while its JSON
  // schema also advertises `basicAuthPassword`. Send both aliases so the
  // frontend remains compatible with either side of that transitional contract.
  if (key === 'n8n' && payload.basicAuthPass !== undefined) {
    payload.basicAuthPassword = payload.basicAuthPass
  }
  return payload
}

const eventConfigKeys = new Set<InstanceConfigKey>(['webhook', 'websocket', 'rabbitmq', 'nats', 'sqs', 'kafka', 'pusher'])

export const current = {
  async status() {
    const info = await root().catch(() => null)
    return { setupRequired: false, version: info?.version || '' }
  },

  async loginAccess(code: string) {
    const value = String(code || '').trim()
    if (!value) throw new CurrentApiError('Informe o código de acesso.', 400)
    await api('/verify-creds', { method: 'POST', token: value })
    saveAccess(value)
    return syntheticSession()
  },

  async me(): Promise<Session> {
    if (!accessCode) throw new CurrentApiError('Acesso não iniciado.', 401)
    await api('/verify-creds', { method: 'POST' })
    return syntheticSession()
  },

  async logout() {
    clearCurrentAccess()
    return { ok: true }
  },

  async overview(): Promise<Overview> {
    const [info, items] = await Promise.all([root(), rawInstances()])
    const connected = items.filter((item) => String(item.connectionStatus || item.status || '').toLowerCase() === 'open').length
    const totals = items.reduce((acc, item) => {
      acc.contacts += Number(item?._count?.Contact || 0)
      acc.conversations += Number(item?._count?.Chat || 0)
      acc.messages += Number(item?._count?.Message || 0)
      return acc
    }, { contacts: 0, conversations: 0, messages: 0 })
    return {
      online: true,
      version: info?.version || '',
      connections: { connected, total: items.length, disconnected: Math.max(0, items.length - connected) },
      totals,
      uptimeSeconds: 0,
      services: [
        { key: 'operation', label: 'Operação', status: 'ok' },
        { key: 'connections', label: 'Conexões', status: items.length === 0 || connected > 0 ? 'ok' : 'attention' },
        { key: 'security', label: 'Segurança', status: 'ok' },
        { key: 'updates', label: 'Atualizações', status: 'ok' },
        { key: 'availability', label: 'Disponibilidade', status: 'ok' },
        { key: 'performance', label: 'Desempenho', status: 'ok' },
      ],
      recent: [],
    }
  },

  async connections(): Promise<ConnectionItem[]> {
    return normalize.connections(await rawInstances())
  },

  async connection(id: string) {
    return publicInstance(await rawInstance(id, true))
  },

  async createConnection(data: any) {
    const payload: any = {
      instanceName: String(data?.instanceName || data?.name || '').trim(),
      integration: data?.integration || 'WHATSAPP-BAILEYS',
      token: data?.token,
    }
    if (data?.number) payload.number = String(data.number).replace(/\D/g, '')
    if (data?.businessId) payload.businessId = String(data.businessId).trim()
    const result = await api('/instance/create', { method: 'POST', data: payload })
    // The dedicated channel immediately resolves the newly created ID for routing.
    await rawInstances(payload.integration === 'GOOGLE-FIND-HUB')
    return result
  },

  async connectConnection(id: string, data: any = {}) {
    return withInstance(id, async (item, name, token) => api(`/instance/connect/${encodeURIComponent(name)}`, {
      token,
      params: data?.pairing && (data?.number || item?.number) ? { number: String(data?.number || item.number).replace(/\D/g, '') } : undefined,
    }))
  },

  async restartConnection(id: string) {
    return withInstance(id, async (_item, name, token) => api(`/instance/restart/${encodeURIComponent(name)}`, { method: 'POST', token }))
  },

  async disconnectConnection(id: string) {
    return withInstance(id, async (_item, name, token) => api(`/instance/logout/${encodeURIComponent(name)}`, { method: 'DELETE', token }))
  },

  async removeConnection(id: string) {
    const result = await withInstance(id, async (_item, name, token) => api(`/instance/delete/${encodeURIComponent(name)}`, { method: 'DELETE', token }))
    await rawInstances()
    return result
  },

  async migrateProvider(id: string, targetProvider: WhatsAppProvider, dryRun = false): Promise<ProviderMigrationResult> {
    const result = await withInstance(id, async (_item, name, token) => api<ProviderMigrationResult>(`/instance/migrateProvider/${encodeURIComponent(name)}`, {
      method: 'POST',
      token,
      timeout: dryRun ? 60000 : 150000,
      data: { targetProvider, dryRun },
    }), true)
    if (!dryRun) await rawInstances()
    return result
  },

  async conversations(id: string): Promise<Conversation[]> {
    return withInstance(id, async (_item, name, token) => normalize.conversations(await api(`/chat/findChats/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { where: {}, sort: 'desc', page: 1, offset: 200 },
    })))
  },

  async messages(id: string, ref = ''): Promise<Message[]> {
    return withInstance(id, async (_item, name, token) => {
      const where = ref ? { key: { remoteJid: ref } } : {}
      return normalize.messages(await api(`/chat/findMessages/${encodeURIComponent(name)}`, {
        method: 'POST', token, data: { where, sort: 'desc', page: 1, offset: ref ? 250 : 150 },
      }))
    })
  },

  async groupInfo(id: string, groupJid: string) {
    return withInstance(id, async (_item, name, token) => api<any>(`/group/findGroupInfos/${encodeURIComponent(name)}`, {
      token, params: { groupJid },
    }))
  },

  async sendText(id: string, number: string, text: string) {
    return withInstance(id, async (_item, name, token) => api(`/message/sendText/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { number: whatsappDestination(number), text },
    }))
  },

  async sendStatus(id: string, data: any, file?: File) {
    return withInstance(id, async (item, name, token) => api(`/message/sendStatus/${encodeURIComponent(name)}`, {
      method: 'POST',
      token,
      timeout: 180000,
      data: statusForm(data, file, String(item?.number || item?.ownerJid || '').split('@', 1)[0].replace(/\D/g, '')),
    }))
  },

  async statuses(id: string, page = 1, limit = 50): Promise<Message[]> {
    return withInstance(id, async (_item, name, token) => normalize.messages(await api(`/chat/findPublishedStatuses/${encodeURIComponent(name)}`, {
      token,
      params: { page, offset: limit },
    })))
  },

  async statusViews(id: string, statusId: string): Promise<{ id: string; count: number; viewers: Array<{ participant: string; status: string }> }> {
    return withInstance(id, async (_item, name, token) => api(`/chat/findPublishedStatusViews/${encodeURIComponent(name)}/${encodeURIComponent(statusId)}`, {
      token,
    }))
  },

  async deleteStatus(id: string, statusId: string) {
    return withInstance(id, async (_item, name, token) => api(`/chat/deleteStatus/${encodeURIComponent(name)}/${encodeURIComponent(statusId)}`, {
      method: 'DELETE',
      token,
    }))
  },

  async statusMedia(id: string, statusId: string): Promise<{ base64: string; mimetype: string }> {
    return withInstance(id, async (_item, name, token) => api(`/chat/getBase64FromMediaMessage/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { message: { key: { id: statusId, remoteJid: 'status@broadcast', fromMe: true } } },
    }))
  },

  async testMessageContacts(id: string, page = 1): Promise<{ items: ContactItem[]; hasMore: boolean }> {
    if (!featureEnabled('testMessageContacts', false)) throw new CurrentApiError('Seleção de contatos desabilitada.', 403)
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw new CurrentApiError('Página inválida.', 400)
    return withInstance(id, async (_item, name, token) => {
      const result = await api<any>(`/chat/findContacts/${encodeURIComponent(name)}`, {
        method: 'POST', token, data: { where: {}, page, offset: 50 },
      })
      const rows = Array.isArray(result) ? result : Array.isArray(result?.records) ? result.records : []
      return { items: normalize.contacts(rows), hasMore: rows.length === 50 }
    })
  },

  async contacts(id: string): Promise<ContactItem[]> {
    return withInstance(id, async (_item, name, token) => normalize.contacts(await api(`/chat/findContacts/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { where: {}, sort: 'asc', page: 1, offset: 500 },
    })))
  },

  async calls(id: string): Promise<WhatsAppCall[]> {
    return withInstance(id, async (item, name, token) => {
      const provider = normalize.normalizeProvider(item.integration)
      if (!normalize.providerCapabilities(provider).calls) return []
      return normalize.calls(await api<any>(`/call/list/${encodeURIComponent(name)}`, { token }))
    })
  },

  async callCapabilities(id: string): Promise<CallCapabilities> {
    return withInstance(id, async (_item, name, token) => api<CallCapabilities>(`/call/capabilities/${encodeURIComponent(name)}`, { token }))
  },

  async offerCall(id: string, number: string, callDuration?: number, isVideo = false) {
    return withInstance(id, async (item, name, token) => {
      const provider = normalize.normalizeProvider(item.integration)
      if (!normalize.providerCapabilities(provider).calls) throw new CurrentApiError('Este provider não oferece chamadas nesta versão.', 409)
      const duration = Number(callDuration || 0)
      return api(`/call/offer/${encodeURIComponent(name)}`, {
        method: 'POST', token, data: { number: String(number).replace(/\D/g, ''), ...(duration > 0 ? { callDuration: duration } : {}), ...(isVideo ? { isVideo: true } : {}) },
      })
    })
  },

  async callAction(id: string, action: 'accept' | 'reject' | 'end' | 'mute', data: any = {}) {
    return withInstance(id, async (item, name, token) => {
      const provider = normalize.normalizeProvider(item.integration)
      if (!normalize.providerCapabilities(provider).calls) throw new CurrentApiError('Este provider não oferece chamadas nesta versão.', 409)
      return api(`/call/${action}/${encodeURIComponent(name)}`, { method: 'POST', token, data })
    })
  },

  async voiceMedia(id: string, callId: string, callbacks: VoiceMediaCallbacks = {}) {
    return withInstance(id, async (item, name, token) => {
      const provider = normalize.normalizeProvider(item.integration)
      if (!normalize.providerCapabilities(provider).voice) throw new CurrentApiError('Áudio de chamada não está disponível neste provider.', 409)
      const mediaToken = token || accessCode
      if (!mediaToken) throw new CurrentApiError('A sessão atual não possui autorização para o áudio da chamada.', 409)
      const session = new VoiceMediaSession({ apiBaseUrl: runtime.apiBaseUrl, instanceName: name, callId, token: mediaToken }, callbacks)
      await session.start()
      return session
    }, true)
  },

  async videoMedia(id: string, callId: string, preparation: VideoMediaPreparation, canvas: HTMLCanvasElement, callbacks: VideoMediaCallbacks = {}) {
    return withInstance(id, async (_item, name, token) => {
      const mediaToken = token || accessCode
      if (!mediaToken) throw new CurrentApiError('A sessão atual não possui autorização para o vídeo da chamada.', 409)
      const { VideoMediaSession } = await import('./video-media')
      const session = new VideoMediaSession({ apiBaseUrl: runtime.apiBaseUrl, instanceName: name, callId, token: mediaToken }, preparation, canvas, callbacks)
      callbacks.onSession?.(session)
      await session.start()
      return session
    }, true)
  },

  async integrationSummaries(id: string): Promise<IntegrationSummary[]> {
    return withInstance(id, async (_item, name, token) => {
      const keys = Object.keys(integrationDefinitions) as IntegrationKey[]
      return Promise.all(keys.map(async (key) => {
        try {
          const rows = listFrom(await api<any>(`/${key}/find/${encodeURIComponent(name)}`, { token }))
          return {
            key,
            label: integrationDefinitions[key].label,
            configured: rows.length > 0,
            count: rows.length,
            status: rows.length > 0 ? 'configured' : 'not_configured',
            detail: rows.length > 0 ? `${rows.length} configuração${rows.length === 1 ? '' : 'ões'}` : 'Pronto para configurar',
          } as IntegrationSummary
        } catch (error: any) {
          return {
            key,
            label: integrationDefinitions[key].label,
            configured: false,
            count: 0,
            status: 'error',
            detail: error?.status === 404 ? 'Não configurado' : 'Verifique a disponibilidade',
          } as IntegrationSummary
        }
      }))
    })
  },

  async findIntegrations(id: string, key: IntegrationKey) {
    return withInstance(id, async (_item, name, token) => listFrom(await api(`/${key}/find/${encodeURIComponent(name)}`, { token })))
  },

  async createIntegration(id: string, key: IntegrationKey, data: any) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/create/${encodeURIComponent(name)}`, { method: 'POST', token, data: integrationPayload(key, data) }))
  },

  async updateIntegration(id: string, key: IntegrationKey, integrationRef: string, data: any) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/update/${encodeURIComponent(integrationRef)}/${encodeURIComponent(name)}`, { method: 'PUT', token, data: integrationPayload(key, data) }))
  },

  async deleteIntegration(id: string, key: IntegrationKey, integrationRef: string) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/delete/${encodeURIComponent(integrationRef)}/${encodeURIComponent(name)}`, { method: 'DELETE', token }))
  },

  async integrationSettings(id: string, key: IntegrationKey) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/fetchSettings/${encodeURIComponent(name)}`, { token }))
  },

  async saveIntegrationSettings(id: string, key: IntegrationKey, data: any) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/settings/${encodeURIComponent(name)}`, { method: 'POST', token, data }))
  },

  async integrationSessions(id: string, key: IntegrationKey, integrationRef: string) {
    return withInstance(id, async (_item, name, token) => listFrom(await api(`/${key}/fetchSessions/${encodeURIComponent(integrationRef)}/${encodeURIComponent(name)}`, { token })))
  },

  async integrationSessionStatus(id: string, key: IntegrationKey, remoteJid: string, status: string) {
    return withInstance(id, async (_item, name, token) => api(`/${key}/changeStatus/${encodeURIComponent(name)}`, { method: 'POST', token, data: { remoteJid, status } }))
  },

  async integrationIgnoreJid(id: string, key: IntegrationKey, remoteJid: string, action: 'add' | 'remove') {
    return withInstance(id, async (_item, name, token) => api(`/${key}/ignoreJid/${encodeURIComponent(name)}`, { method: 'POST', token, data: { remoteJid, action } }))
  },

  async openAiCredentials(id: string) {
    return withInstance(id, async (_item, name, token) => listFrom(await api(`/openai/creds/${encodeURIComponent(name)}`, { token })))
  },

  async createOpenAiCredential(id: string, data: { name: string; apiKey: string }) {
    return withInstance(id, async (_item, name, token) => api(`/openai/creds/${encodeURIComponent(name)}`, { method: 'POST', token, data }))
  },

  async deleteOpenAiCredential(id: string, credentialId: string) {
    return withInstance(id, async (_item, name, token) => api(`/openai/creds/${encodeURIComponent(credentialId)}/${encodeURIComponent(name)}`, { method: 'DELETE', token }))
  },

  async openAiModels(id: string, credentialId: string) {
    return withInstance(id, async (_item, name, token) => listFrom(await api(`/openai/getModels/${encodeURIComponent(name)}`, {
      token,
      params: credentialId ? { openaiCredsId: credentialId } : undefined,
    })))
  },

  integrationId(item: any, key: IntegrationKey) {
    return integrationId(item, key)
  },

  async loadInstanceConfig(id: string, key: InstanceConfigKey) {
    return withInstance(id, async (_item, name, token) => api<any>(`/${key}/find/${encodeURIComponent(name)}`, { token }))
  },

  async saveInstanceConfig(id: string, key: InstanceConfigKey, data: any) {
    return withInstance(id, async (_item, name, token) => {
      const payload = eventConfigKeys.has(key) ? { [key]: data } : data
      return api(`/${key}/set/${encodeURIComponent(name)}`, { method: 'POST', token, data: payload })
    })
  },


  async findHubAvatar(id: string, deviceId: string, avatar?: string | null) {
    return withInstance(id, async (_item, name, token) => api<{avatarData: string | null}>(`/findhub/device/avatar/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, { token, method: avatar === undefined ? 'GET' : 'PUT', data: avatar === undefined ? undefined : { avatar } }))
  },
  async findHubSnapshot(id: string) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/tracking/snapshot/${encodeURIComponent(name)}`, { token }))
  },
  async findHubSettings(id: string, data?: any) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/tracking/settings/${encodeURIComponent(name)}`, { token, method: data ? 'PUT' : 'GET', data }))
  },
  async findHubTraccarConnection(id: string, data?: any) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/traccar/configuration/${encodeURIComponent(name)}`, { token, method: data ? 'PUT' : 'GET', data, timeout: 65000 }))
  },
  async findHubTraccarProvision(id: string, deviceId: string) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/traccar/provision/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, { token, method: 'POST', timeout: 125000 }))
  },
  async findHubStream(id: string, signal: AbortSignal, onEvent: (event: any) => void) {
    const { readFindHubStream } = await import('./findhub-stream')
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(`${runtime.apiBaseUrl}/findhub/tracking/stream/${encodeURIComponent(name)}`, {
        credentials: 'same-origin', headers: { apikey: token || accessCode, Accept: 'text/event-stream' }, signal,
      })
      if (!response.ok) throw new CurrentApiError('Não foi possível abrir o acompanhamento realtime.', response.status)
      await readFindHubStream(response, signal, onEvent)
    })
  },

  async findHubBrowserAuth(id: string, operation: 'start' | 'exchange' | 'complete' | 'cancel', data: any) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/auth/browser/${operation}/${encodeURIComponent(name)}`, {
      method: 'POST', token, data, timeout: operation === 'start' ? 135000 : operation === 'complete' ? 240000 : operation === 'exchange' ? 65000 : 45000,
    }))
  },
  async findHubDownloadHelper(id: string) {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(`${runtime.apiBaseUrl}/findhub/auth/extension/${encodeURIComponent(name)}`, {
        credentials: 'same-origin', headers: { apikey: token || accessCode }, signal: AbortSignal.timeout(30000),
      })
      if (!response.ok) throw new Error('Não foi possível obter a extensão desta instalação.')
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'Connect-FindHub-Auth.zip'; anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    })
  },
  async findHubDisconnect(id: string) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/disconnect/${encodeURIComponent(name)}`, { method: 'POST', token }))
  },
  async findHubTraccar(id: string, deviceId: string, method: 'GET' | 'PUT' | 'DELETE' = 'GET', data?: any) {
    return withInstance(id, async (_item, name, token) => api<any>(`/findhub/traccar/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, { method, token, data }))
  },

  async findHubAuthStart(id: string, email: string) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/auth/start/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { email },
    }))
  },

  async findHubAuthStatus(id: string) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/auth/status/${encodeURIComponent(name)}`, { token }))
  },

  async findHubImportCredentials(id: string, data: any) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/auth/import/${encodeURIComponent(name)}`, {
      method: 'POST', token, data,
    }))
  },

  async findHubDevices(id: string) {
    return withInstance(id, async (_item, name, token) => api<any[]>(`/findhub/devices/${encodeURIComponent(name)}`, { token }))
  },

  async findHubRefreshDevices(id: string) {
    return withInstance(id, async (_item, name, token) => api<any[]>(`/findhub/devices/refresh/${encodeURIComponent(name)}`, {
      method: 'POST', token,
    }))
  },

  async findHubCaptureCatalog(id: string, catalog: 'spot' | 'android' | 'auto' | 'fastpair' | 'supervised') {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/catalog/${catalog}/${encodeURIComponent(name)}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { apikey: token || accessCode },
          signal: AbortSignal.timeout(45000),
        },
      )
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new CurrentApiError(text || 'Não foi possível capturar o catálogo protobuf.', response.status)
      }
      const disposition = response.headers.get('content-disposition') || ''
      const fileName = disposition.match(/filename="([^"]+)"/i)?.[1] || `findhub-devices-${catalog}.pb`
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = fileName
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    })
  },

  async findHubCaptureDeviceUpdate(id: string, deviceId: string, timeoutMs = 120000) {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/device-update/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            apikey: token || accessCode,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ timeoutMs }),
          signal: AbortSignal.timeout(Math.min(2147483647, timeoutMs + 15000)),
        },
      )
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new CurrentApiError(text || 'Não foi possível capturar o DeviceUpdate protobuf.', response.status)
      }
      const disposition = response.headers.get('content-disposition') || ''
      const fileName =
        disposition.match(/filename="([^"]+)"/i)?.[1] || `findhub-device-update-${deviceId}.pb`
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = fileName
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 5000)
    })
  },

  async findHubProtocolInventory(id: string) {
    return withInstance(id, async (_item, name, token) =>
      api<any>(`/findhub/protocol/inventory/${encodeURIComponent(name)}`, { token }),
    )
  },

  async findHubProtocolState(id: string) {
    return withInstance(id, async (_item, name, token) =>
      api<any>(`/findhub/protocol/state/${encodeURIComponent(name)}`, { token, timeout: 45000 }),
    )
  },

  async findHubDownloadProtocolInventory(id: string) {
    const inventory = await this.findHubProtocolInventory(id)
    const url = URL.createObjectURL(new Blob([JSON.stringify(inventory, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `findhub-protocol-inventory-${id}.json`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  },

  async findHubCaptureCatalogRequest(id: string, catalog: 'spot'|'android'|'auto'|'fastpair'|'supervised') {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/request/catalog/${catalog}/${encodeURIComponent(name)}`,
        { method: 'POST', credentials: 'same-origin', headers: { apikey: token || accessCode }, signal: AbortSignal.timeout(45000) },
      )
      await downloadCurrentFile(response, `findhub-request-devices-${catalog}.pb`, 'Não foi possível gerar o request DevicesList.')
    })
  },

  async findHubCaptureEidInfo(id: string, requestOnly = false) {
    return withInstance(id, async (_item, name, token) => {
      const suffix = requestOnly ? 'request/eid-info' : 'eid-info'
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/${suffix}/${encodeURIComponent(name)}`,
        { method: 'POST', credentials: 'same-origin', headers: { apikey: token || accessCode }, signal: AbortSignal.timeout(45000) },
      )
      await downloadCurrentFile(response, requestOnly ? 'findhub-request-get-eid-info.pb' : 'findhub-get-eid-info.pb', 'Não foi possível obter o protobuf GetEidInfo.')
    })
  },

  async findHubCaptureSecurityUnlockRequest(id: string) {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/request/security-unlock/${encodeURIComponent(name)}`,
        { method: 'POST', credentials: 'same-origin', headers: { apikey: token || accessCode }, signal: AbortSignal.timeout(30000) },
      )
      await downloadCurrentFile(response, 'findhub-request-security-unlock.pb', 'Não foi possível gerar o request finder_hw.')
    })
  },

  async findHubCaptureActionRequest(id: string, deviceId: string, action: 'locate'|'sound-start'|'sound-stop') {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/request/action/${action}/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`,
        { method: 'POST', credentials: 'same-origin', headers: { apikey: token || accessCode }, signal: AbortSignal.timeout(30000) },
      )
      await downloadCurrentFile(response, `findhub-request-${action}-${deviceId}.pb`, 'Não foi possível gerar o ExecuteAction protobuf.')
    })
  },

  async findHubCaptureProtocolArchive(id: string, timeoutMs = 30000, deviceIds?: string[]) {
    return withInstance(id, async (_item, name, token) => {
      const response = await fetch(
        `${runtime.apiBaseUrl}/findhub/protocol/capture/archive/${encodeURIComponent(name)}`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { apikey: token || accessCode, 'content-type': 'application/json' },
          body: JSON.stringify({ includeDeviceUpdates: true, timeoutMs, deviceIds }),
          signal: AbortSignal.timeout(600000),
        },
      )
      await downloadCurrentFile(response, `findhub-protocol-lab-${id}.zip`, 'Não foi possível montar o pacote Protocol Lab.')
    })
  },

  async findHubLocate(id: string, deviceId: string, timeoutMs?: number) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/locate/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, {
      method: 'POST', token, timeout: Math.min(2147483647, (timeoutMs ?? 120000) + 10000), data: { timeoutMs },
    }))
  },

  async findHubSound(id: string, deviceId: string, operation: 'start' | 'stop', component = 'UNSPECIFIED') {
    return withInstance(id, async (_item, name, token) => api(
      `/findhub/sound/${operation}/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`,
      { method: 'POST', token, data: { component } },
    ))
  },

  async findHubStartTracking(id: string, deviceId: string, intervalSeconds = 60, timeoutMs?: number) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/tracking/start/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, {
      method: 'POST', token, data: { intervalSeconds, timeoutMs },
    }))
  },

  async findHubStopTracking(id: string, deviceId: string) {
    return withInstance(id, async (_item, name, token) => api(`/findhub/tracking/stop/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, {
      method: 'POST', token,
    }))
  },

  async findHubPositions(id: string, deviceId: string, limit = 100, from?: string, to?: string) {
    return withInstance(id, async (_item, name, token) => api<any[]>(`/findhub/positions/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`, {
      token, params: { limit, from, to },
    }))
  },

  async findHubReconcile(id: string, deviceId: string, data: any = {}) {
    const timeout = Math.min(
      2147483647,
      Number(data.timeoutMs ?? 30000) * Number(data.attempts ?? 3) + 15000,
    )
    return withInstance(id, async (_item, name, token) => api<any>(
      `/findhub/positions/reconcile/${encodeURIComponent(deviceId)}/${encodeURIComponent(name)}`,
      { method: 'POST', token, data, timeout },
    ))
  },

  async health() {
    return api<any>('/health', { token: '' })
  },

  async updates() {
    const info = await root()
    return { currentVersion: info?.version || '', version: info?.version || '', available: false, message: 'Sua instalação está pronta para receber atualizações quando disponíveis.' }
  },

  async users(): Promise<UserItem[]> { return [] },
  async roles() { return [] },
  async audit(): Promise<AuditItem[]> { return [] },
  async embeddingSettings(): Promise<ManagerEmbeddingSettings> {
    return api<ManagerEmbeddingSettings>('/manager-api/v1/embedding')
  },
  async saveEmbeddingSettings(data: { version: number; enabled: boolean; allowedOrigins: string[] }): Promise<ManagerEmbeddingSettings> {
    return api<ManagerEmbeddingSettings>('/manager-api/v1/embedding', { method: 'PUT', data })
  },
  async optionalServices() {
    const result = await api<any>('/manager-api/v1/services', { timeout: 60000 })
    return Array.isArray(result?.services) ? result.services : []
  },
  async updateOptionalService(id: string, input: { enabled: boolean; version: number; deferUntilRestart?: boolean }) {
    return api<any>(`/manager-api/v1/services/${encodeURIComponent(id)}`, { method: 'PUT', data: input, timeout: 330000 })
  },
  async traccarOverview(): Promise<{ server: any; devices: any[]; positions: any[]; refreshedAt: string; map?: { tileUrl: string } }> {
    return api<{ server: any; devices: any[]; positions: any[]; refreshedAt: string; map?: { tileUrl: string } }>('/manager-api/v1/traccar/overview')
  },
  async storagePolicy() { return api<any>('/manager-api/v1/storage/policy') },
  async saveStoragePolicy(data: any) { return api<any>('/manager-api/v1/storage/policy', { method: 'PUT', data }) },
  async storageExecutions(input: { page?: number; limit?: number; until?: string } = {}) {
    return api<any>('/manager-api/v1/storage/executions', { params: input })
  },
  async storageOverview(instanceId?: string): Promise<ManagerStorageOverview> {
    return api<ManagerStorageOverview>('/manager-api/v1/storage/overview', { params: instanceId ? { instanceId } : undefined })
  },
  async storageCleanupPreview(data: { scope: 'global' | 'instance'; instanceId?: string; resource: string; olderThanDays: number; limit?: number }) {
    return api<any>('/manager-api/v1/storage/cleanup/preview', { method: 'POST', data, timeout: 60000 })
  },
  async storageCleanup(data: { planId: string; confirm: boolean }) {
    return api<any>('/manager-api/v1/storage/cleanup', { method: 'POST', data, timeout: 120000 })
  },
  async transcriptionList(limit = 100): Promise<TranscriptionJob[]> {
    return api<TranscriptionJob[]>('/v1/transcriptions', { params: { limit } })
  },
  async transcriptionHealth(): Promise<any> {
    return api<any>('/v1/transcriptions/health')
  },
  async downloadSpeechModel(modelId: string, force = false): Promise<any> {
    return api<any>(`/v1/speech/models/${encodeURIComponent(modelId)}/download`, { method: 'POST', data: { force }, timeout: 60000 })
  },
  async uploadTranscription(file: File, language = ''): Promise<TranscriptionJob> {
    const data = new FormData()
    data.append('audio', file, file.name)
    if (language) data.append('language', language)
    return api<TranscriptionJob>('/v1/transcriptions/upload', { method: 'POST', data, timeout: 180000 })
  },
  async transcription(jobId: string): Promise<TranscriptionJob> {
    return api<TranscriptionJob>(`/v1/transcriptions/${encodeURIComponent(jobId)}`)
  },
  async retryTranscription(jobId: string): Promise<TranscriptionJob> {
    return api<TranscriptionJob>(`/v1/transcriptions/${encodeURIComponent(jobId)}/retry`, { method: 'POST' })
  },
  async deleteTranscription(jobId: string): Promise<{ id: string; deleted: boolean; sourceRemoved?: boolean; sourceRetained?: boolean }> {
    return api<{ id: string; deleted: boolean; sourceRemoved?: boolean; sourceRetained?: boolean }>(`/v1/transcriptions/${encodeURIComponent(jobId)}`, { method: 'DELETE' })
  },
  async dictate(file: File, input: { language: string; instanceId?: string; durationMs: number; idempotencyKey: string }): Promise<DictationAccepted> {
    const data = new FormData()
    data.append('audio', file, file.name)
    data.append('language', input.language)
    data.append('durationMs', String(input.durationMs))
    data.append('idempotencyKey', input.idempotencyKey)
    if (input.instanceId) data.append('instanceId', input.instanceId)
    return api<DictationAccepted>('/v1/speech/dictation', {
      method: 'POST', data, timeout: 60000,
      headers: input.instanceId ? { 'X-Speech-Instance-Id': input.instanceId } : undefined,
    })
  },
  async dictationJob(jobId: string, timeout?: number): Promise<TranscriptionJob> {
    return api<TranscriptionJob>(`/v1/speech/dictation/${encodeURIComponent(jobId)}`, { timeout })
  },
  async cancelDictation(jobId: string): Promise<TranscriptionJob> {
    return api<TranscriptionJob>(`/v1/speech/dictation/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', timeout: 10000 })
  },
  async speechHealth(): Promise<any> { return api<any>('/v1/speech/health') },
  async transcribeMessage(messageId: string, instanceId: string, language = 'pt-BR', idempotencyKey = crypto.randomUUID()): Promise<TranscriptionJob> {
    return api<TranscriptionJob>('/v1/speech/transcriptions', {
      method: 'POST',
      data: { messageId, instanceId, language, idempotencyKey },
      timeout: 60000,
    })
  },
  async speechJob(jobId: string): Promise<TranscriptionJob> {
    return api<TranscriptionJob>(`/v1/speech/transcriptions/${encodeURIComponent(jobId)}`)
  },
  async security() { return normalize.security({}) },
  async setup() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async verify() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async beginTwoStep() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async confirmTwoStep() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async regenerateRecovery() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async changePassword() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async createUser() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async updateUser() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
  async removeUser() { throw new CurrentApiError('Este recurso ainda não está habilitado nesta instalação.', 409) },
}
