/** A configured destination is fail-closed for unknown events, group/LID or ambiguous records. */
export function normalizeWebhookNumber(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const directJid = /^(\d{8,15})@s\.whatsapp\.net$/.exec(raw);
  if (directJid) return /^[1-9]/.test(directJid[1]) ? directJid[1] : null;
  if (!/^\+?[1-9][\d ().-]{6,38}$/.test(raw)) return null;
  const digits = raw.replace(/[+ ().-]/g, '');
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}
export function normalizeWebhookNumbers(values: unknown): string[] {
  if (!Array.isArray(values) || values.length > 100) throw new Error('Informe até 100 números internacionais.');
  const numbers = values.map(normalizeWebhookNumber);
  if (numbers.some((number) => !number)) throw new Error('Número inválido. Use DDI, DDD e número ou JID individual.');
  return [...new Set(numbers as string[])];
}
function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
/** Do not trust participants, sender, bare LIDs, group IDs or message content as routing identity. */
function matches(item: unknown, allowed: Set<string>): boolean {
  const row = asObject(item);
  if (!row) return false;
  const key = asObject(row.key);
  const remote = key?.remoteJid ?? row.remoteJid;
  if (typeof remote !== 'string' || !/^[1-9]\d{7,14}@s\.whatsapp\.net$/.test(remote)) return false;
  return allowed.has(remote.slice(0, remote.indexOf('@')));
}
const eligibleEvents = new Set(['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'MESSAGES_DELETE', 'SEND_MESSAGE']);
export function filterWebhookPayload(
  payload: Record<string, unknown>,
  event: string,
  configured: unknown,
): Record<string, unknown> | null {
  if (configured === undefined || configured === null || (Array.isArray(configured) && !configured.length))
    return payload;
  let allowed: Set<string>;
  try {
    allowed = new Set(normalizeWebhookNumbers(configured));
  } catch {
    return null;
  }
  if (!eligibleEvents.has(event)) return null;
  const data = payload.data;
  let filtered: unknown;
  if (Array.isArray(data)) {
    const rows = data.filter((item) => matches(item, allowed));
    if (!rows.length) return null;
    filtered = rows;
  } else {
    const row = asObject(data);
    if (!row) return null;
    // Strip arbitrary batch metadata because it can reference other conversations.
    if (Array.isArray(row.messages)) {
      const messages = row.messages.filter((item) => matches(item, allowed));
      if (!messages.length) return null;
      filtered = { messages };
    } else if (matches(row, allowed)) {
      filtered = row;
    } else return null;
  }
  // Filtered targets never receive unrelated extra payload fields.
  const { event: originalEvent, instance, date_time, sender, server_url, apikey } = payload;
  return { event: originalEvent, instance, data: filtered, date_time, sender, server_url, apikey };
}
