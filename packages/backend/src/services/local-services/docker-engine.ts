import { request } from 'http';
import { execDocker } from '../docker-container-backend';

export type ContainerState = 'running' | 'stopped' | 'absent';

export interface PullProgress {
  doneBytes: number;
  layersTotalBytes: number;
}

export interface RunSpec {
  name: string;
  image: string;
  labels: Record<string, string>;
  envFile?: string;
  mounts: Array<{ source: string; target: string; readOnly: boolean }>;
  memoryBytes?: number;
  network?: string;
  publish?: { host: string; hostPort: number; containerPort: number };
  restart: 'unless-stopped' | 'no';
}

export interface DockerEngine {
  architecture(): Promise<string>;
  memoryTotalBytes(): Promise<number>;
  imagePresent(ref: string): Promise<boolean>;
  imageSizeBytes(ref: string): Promise<number | null>;
  pull(ref: string, onProgress: (p: PullProgress) => void, signal?: AbortSignal): Promise<void>;
  removeImage(ref: string): Promise<void>;
  containerState(name: string): Promise<ContainerState>;
  run(spec: RunSpec): Promise<void>;
  start(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  memoryUsageBytes(name: string): Promise<number | null>;
}

export class PullError extends Error {
  constructor(
    message: string,
    readonly network: boolean,
  ) {
    super(message);
  }
}

const NETWORK_HINT = /dial tcp|i\/o timeout|no such host|TLS handshake|connection refused|connection reset|network is unreachable|temporary failure in name resolution|EOF|timeout/i;

export function isNetworkPullMessage(message: string): boolean {
  return NETWORK_HINT.test(message);
}

export function splitImageRef(ref: string): { fromImage: string; tag: string } {
  const at = ref.indexOf('@');
  if (at > 0) return { fromImage: ref.slice(0, at), tag: ref.slice(at + 1) };
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon > slash) return { fromImage: ref.slice(0, colon), tag: ref.slice(colon + 1) };
  return { fromImage: ref, tag: 'latest' };
}

export class PullProgressTracker {
  private layers = new Map<string, { current: number; total: number }>();

  update(event: any): PullProgress | null {
    const id = typeof event?.id === 'string' ? event.id : '';
    const status = String(event?.status ?? '');
    if (!id) return null;
    const detail = event?.progressDetail ?? {};
    const layer = this.layers.get(id) ?? { current: 0, total: 0 };
    if (status === 'Downloading' && typeof detail.current === 'number') {
      layer.current = detail.current;
      if (typeof detail.total === 'number' && detail.total > 0) layer.total = detail.total;
    } else if (status === 'Download complete' || status === 'Pull complete' || status === 'Already exists') {
      if (layer.total > 0) layer.current = layer.total;
      else layer.current = Math.max(layer.current, 0);
    } else if (status !== 'Pulling fs layer' && status !== 'Waiting' && status !== 'Verifying Checksum' && status !== 'Extracting') {
      return null;
    }
    this.layers.set(id, layer);
    return this.snapshot();
  }

  snapshot(): PullProgress {
    let done = 0;
    let total = 0;
    for (const l of this.layers.values()) {
      done += l.current;
      total += l.total;
    }
    return { doneBytes: done, layersTotalBytes: total };
  }
}

export function parseMemoryUsage(text: string): number | null {
  const m = /^\s*([\d.]+)\s*([KMGT]?i?B)/i.exec(text);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const factor: Record<string, number> = {
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
  };
  return factor[unit] ? Math.round(n * factor[unit]) : null;
}

export function runArgs(spec: RunSpec): string[] {
  const args = ['run', '-d', '--name', spec.name, '--restart', spec.restart];
  for (const [k, v] of Object.entries(spec.labels)) args.push('--label', `${k}=${v}`);
  if (spec.envFile) args.push('--env-file', spec.envFile);
  for (const m of spec.mounts) args.push('-v', `${m.source}:${m.target}${m.readOnly ? ':ro' : ''}`);
  if (spec.memoryBytes) args.push('--memory', `${Math.floor(spec.memoryBytes / (1024 * 1024))}m`);
  if (spec.network) args.push('--network', spec.network);
  if (spec.publish) args.push('-p', `${spec.publish.host}:${spec.publish.hostPort}:${spec.publish.containerPort}`);
  args.push(spec.image);
  return args;
}

async function docker(args: string[], timeoutMs = 60_000): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return execDocker(args, { timeoutMs });
}

export function createDockerEngine(socketPath = process.env.DOCKER_SOCKET || '/var/run/docker.sock'): DockerEngine {
  return {
    async architecture() {
      const r = await docker(['info', '--format', '{{.Architecture}}'], 15_000);
      if (r.status !== 0) throw new Error(r.stderr.trim() || 'docker info failed');
      return r.stdout.trim();
    },
    async memoryTotalBytes() {
      const r = await docker(['info', '--format', '{{.MemTotal}}'], 15_000);
      return r.status === 0 ? Number(r.stdout.trim()) || 0 : 0;
    },
    async imagePresent(ref) {
      const r = await docker(['image', 'inspect', '--format', '{{.Id}}', ref], 15_000);
      return r.status === 0;
    },
    async imageSizeBytes(ref) {
      const r = await docker(['image', 'inspect', '--format', '{{.Size}}', ref], 15_000);
      return r.status === 0 ? Number(r.stdout.trim()) || null : null;
    },
    pull(ref, onProgress, signal) {
      const { fromImage, tag } = splitImageRef(ref);
      const path = `/images/create?fromImage=${encodeURIComponent(fromImage)}&tag=${encodeURIComponent(tag)}`;
      const tracker = new PullProgressTracker();
      return new Promise<void>((resolve, reject) => {
        let failure: PullError | null = null;
        const req = request({ socketPath, path, method: 'POST', signal }, (res) => {
          let buffer = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            buffer += chunk;
            let nl = buffer.indexOf('\n');
            while (nl >= 0) {
              const line = buffer.slice(0, nl).trim();
              buffer = buffer.slice(nl + 1);
              nl = buffer.indexOf('\n');
              if (!line) continue;
              try {
                const event = JSON.parse(line);
                if (event.error || event.errorDetail) {
                  const message = String(event.error ?? event.errorDetail?.message ?? 'pull failed');
                  failure = new PullError(message, isNetworkPullMessage(message));
                  continue;
                }
                const p = tracker.update(event);
                if (p) onProgress(p);
              } catch {
                continue;
              }
            }
          });
          res.on('end', () => {
            if (res.statusCode && res.statusCode >= 400) {
              const message = buffer.trim() || `HTTP ${res.statusCode}`;
              return reject(new PullError(message, isNetworkPullMessage(message)));
            }
            if (failure) return reject(failure);
            resolve();
          });
          res.on('error', (err) => reject(new PullError(err.message, true)));
        });
        req.on('error', (err: any) => {
          if (err?.name === 'AbortError') return reject(err);
          reject(new PullError(err?.message ?? String(err), false));
        });
        req.end();
      });
    },
    async removeImage(ref) {
      await docker(['image', 'rm', ref], 60_000);
    },
    async containerState(name) {
      const r = await docker(['inspect', '--format', '{{.State.Running}}', name], 15_000);
      if (r.status !== 0) return 'absent';
      return r.stdout.trim() === 'true' ? 'running' : 'stopped';
    },
    async run(spec) {
      const r = await docker(runArgs(spec), 120_000);
      if (r.status !== 0) throw new Error(r.stderr.trim() || 'docker run failed');
    },
    async start(name) {
      const r = await docker(['start', name], 60_000);
      if (r.status !== 0) throw new Error(r.stderr.trim() || 'docker start failed');
    },
    async remove(name) {
      await docker(['rm', '-f', name], 60_000);
    },
    async memoryUsageBytes(name) {
      const r = await docker(['stats', '--no-stream', '--format', '{{.MemUsage}}', name], 20_000);
      return r.status === 0 ? parseMemoryUsage(r.stdout) : null;
    },
  };
}
