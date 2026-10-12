import http from 'http';

export const OPTIONAL_SERVICE_IDS = ['kafka', 'traccar', 'nats', 'transcription'] as const;
export type OptionalServiceId = (typeof OPTIONAL_SERVICE_IDS)[number];
export type OptionalServiceAction = 'start' | 'stop';

export type ComponentState = { name: string; state: string; health: string | null };
export type AgentServiceState = {
  service: string;
  active: boolean;
  healthy: boolean;
  components: ComponentState[];
};

export class ServiceControlUnavailable extends Error {
  constructor(message = 'O controlador seguro de serviços não está disponível nesta instalação.') {
    super(message);
    this.name = 'ServiceControlUnavailable';
  }
}

function isServiceId(value: string): value is OptionalServiceId {
  return (OPTIONAL_SERVICE_IDS as readonly string[]).includes(value);
}

function validateStatus(data: unknown, id: OptionalServiceId): AgentServiceState {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ServiceControlUnavailable();
  const result = data as Record<string, unknown>;
  if (
    result.service !== id ||
    typeof result.active !== 'boolean' ||
    typeof result.healthy !== 'boolean' ||
    !Array.isArray(result.components)
  ) {
    throw new ServiceControlUnavailable();
  }
  const components: ComponentState[] = result.components.map((item: any) => {
    if (
      !item ||
      typeof item.name !== 'string' ||
      typeof item.state !== 'string' ||
      (item.health !== null && typeof item.health !== 'string')
    )
      throw new ServiceControlUnavailable();
    return { name: item.name, state: item.state, health: item.health };
  });
  return { service: id, active: result.active, healthy: result.healthy, components };
}

function request(service: OptionalServiceId, action?: OptionalServiceAction): Promise<AgentServiceState> {
  if (!isServiceId(service)) return Promise.reject(new ServiceControlUnavailable());
  // Only the fixed private Compose-network service is allowed. Never permit
  // user-provided URLs, external hosts, Docker socket paths or arbitrary ports.
  const endpoint = process.env.SERVICE_CONTROL_URL || '';
  const token = process.env.SERVICE_CONTROL_TOKEN || '';
  if (endpoint !== 'http://service-control:8787' || token.length < 32 || /CHANGE_ME/i.test(token))
    return Promise.reject(new ServiceControlUnavailable());
  const path = '/v1/services/' + service + (action ? '/' + action : '');
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: 'service-control',
        port: 8787,
        path,
        method: action ? 'POST' : 'GET',
        timeout: action ? 900_000 : 15_000,
        headers: { 'Content-Length': '0', 'X-Control-Token': token },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 65_536) {
            response.destroy();
            reject(new ServiceControlUnavailable());
          } else chunks.push(chunk);
        });
        response.on('end', () => {
          if (bytes > 65_536) return;
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (response.statusCode !== 200)
              throw new ServiceControlUnavailable(
                response.statusCode === 409
                  ? 'Há uma operação de serviços em andamento. Tente novamente após sua conclusão.'
                  : 'O controlador não conseguiu concluir a operação. Consulte seu diagnóstico.',
              );
            resolve(validateStatus(data, service));
          } catch (error) {
            reject(error instanceof ServiceControlUnavailable ? error : new ServiceControlUnavailable());
          }
        });
        response.on('error', () => reject(new ServiceControlUnavailable()));
      },
    );
    req.on('timeout', () =>
      req.destroy(new ServiceControlUnavailable('Tempo limite do controlador de serviços excedido.')),
    );
    req.on('error', () => reject(new ServiceControlUnavailable()));
    req.end();
  });
}

export const serviceControlClient = {
  status: (id: OptionalServiceId) => request(id),
  transition: (id: OptionalServiceId, action: OptionalServiceAction) => request(id, action),
};
