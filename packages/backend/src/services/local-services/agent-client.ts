import type { LocalServiceOffer, LocalServiceProblem, LocalServiceStatus } from '@teros/shared';

export interface LocalServiceSnapshot {
  offer: LocalServiceOffer;
  status: LocalServiceStatus;
}

export interface LocalServiceAgent {
  get(id: string): Promise<LocalServiceSnapshot>;
  install(id: string, variant: string, apiKey?: string): Promise<LocalServiceStatus>;
  cancel(id: string): Promise<boolean>;
  ensure(id: string): Promise<LocalServiceStatus>;
  remove(id: string): Promise<{ freedBytes: number }>;
}

export class LocalServiceAgentError extends Error {
  constructor(readonly problem: LocalServiceProblem) {
    super(problem.code);
  }
}

export function createLocalServiceAgent(params: {
  url?: string;
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
} = {}): LocalServiceAgent {
  const base = (params.url ?? process.env.CONTAINER_AGENT_URL ?? 'http://127.0.0.1:10011').replace(/\/$/, '');
  const token = params.token ?? process.env.CONTAINER_AGENT_TOKEN ?? '';
  const fetchImpl = params.fetchImpl ?? fetch;

  async function call<T>(method: string, path: string, body?: unknown, timeoutMs = params.timeoutMs ?? 10_000): Promise<T> {
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new LocalServiceAgentError({ code: 'agent_unreachable' });
    }
    const data = (await res.json().catch(() => ({}))) as any;
    if (res.status === 409 && data?.problem?.code) throw new LocalServiceAgentError(data.problem);
    if (res.status === 404) throw new LocalServiceAgentError({ code: 'agent_unreachable', params: { detail: 'no local services' } });
    if (!res.ok) {
      throw new LocalServiceAgentError({
        code: 'start_failed',
        params: { message: String(data?.error ?? `HTTP ${res.status}`).slice(0, 300) },
      });
    }
    return data as T;
  }

  return {
    get: (id) => call<LocalServiceSnapshot>('GET', `/v1/services/${encodeURIComponent(id)}`),
    install: (id, variant, apiKey) =>
      call<LocalServiceStatus>('POST', `/v1/services/${encodeURIComponent(id)}/install`, { variant, ...(apiKey ? { apiKey } : {}) }),
    cancel: async (id) =>
      (await call<{ cancelled: boolean }>('POST', `/v1/services/${encodeURIComponent(id)}/cancel`, {})).cancelled,
    ensure: (id) => call<LocalServiceStatus>('POST', `/v1/services/${encodeURIComponent(id)}/ensure`, {}, 150_000),
    remove: (id) => call<{ freedBytes: number }>('DELETE', `/v1/services/${encodeURIComponent(id)}`, undefined, 120_000),
  };
}
