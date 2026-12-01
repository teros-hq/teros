import {
  emptyLocalServiceStatus,
  type LocalServiceHost,
  type LocalServiceOffer,
  type LocalServiceProblem,
  type LocalServiceStatus,
  type LocalServiceStep,
  type LocalServiceStepId,
  type LocalServiceVariantOffer,
} from '@teros/shared';
import { createHash } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'fs/promises';
import { cpus } from 'os';
import { dirname, join } from 'path';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import {
  isDownload,
  type LocalServiceDownload,
  type LocalServiceSpec,
  type LocalServiceVariantSpec,
  normalizeArch,
  variantDownloadBytes,
  variantOf,
} from './catalog';
import { availableMemoryBytes } from './available-memory';
import { type DockerEngine, PullError } from './docker-engine';

export interface HostProbe {
  cpus(): number;
  memoryAvailableBytes(): number;
  diskFreeBytes(dir: string): Promise<number>;
}

export const realHostProbe: HostProbe = {
  cpus: () => cpus().length,
  memoryAvailableBytes: () => availableMemoryBytes(),
  async diskFreeBytes(dir) {
    let probe = dir;
    for (;;) {
      try {
        const s = await statfs(probe);
        return Number(s.bavail) * Number(s.bsize);
      } catch {
        const up = dirname(probe);
        if (up === probe) return 0;
        probe = up;
      }
    }
  },
};

export interface RunnerOptions {
  spec: LocalServiceSpec;
  root: string;
  engine: DockerEngine;
  host?: HostProbe;
  network?: string | null;
  labels?: Record<string, string>;
  fetchImpl?: typeof fetch;
  healthIntervalMs?: number;
}

interface SavedState {
  variant: string;
  apiKey?: string;
  image: string;
  installing?: boolean;
  installedAt?: string;
  port?: number;
}

export class LocalServiceError extends Error {
  constructor(readonly problem: LocalServiceProblem) {
    super(problem.code);
  }
}

const DISK_MARGIN = 200_000_000;

function fail(code: LocalServiceProblem['code'], step?: LocalServiceStepId, params?: Record<string, string>): never {
  throw new LocalServiceError({ code, ...(step ? { step } : {}), ...(params ? { params } : {}) });
}

function isAbort(err: any): boolean {
  return err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
}

function isNetworkError(err: any): boolean {
  const code = err?.cause?.code ?? err?.code ?? '';
  return (
    err?.name === 'TypeError' ||
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR/.test(String(code)) ||
    /fetch failed|terminated|socket/i.test(String(err?.message ?? ''))
  );
}

async function dirBytes(dir: string): Promise<number> {
  let total = 0;
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }> = [];
  try {
    entries = (await readdir(dir, { withFileTypes: true })) as any;
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await dirBytes(p);
    else if (e.isFile()) total += (await stat(p).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

export class LocalServiceRunner {
  private readonly spec: LocalServiceSpec;
  private readonly engine: DockerEngine;
  private readonly host: HostProbe;
  private readonly fetchImpl: typeof fetch;
  private job: { status: LocalServiceStatus; abort: AbortController; done: Promise<void> } | null = null;
  private lastFailure: LocalServiceStatus | null = null;

  constructor(private readonly opts: RunnerOptions) {
    this.spec = opts.spec;
    this.engine = opts.engine;
    this.host = opts.host ?? realHostProbe;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  get serviceDir(): string {
    return join(this.opts.root, this.spec.id);
  }

  get dataDir(): string {
    return join(this.serviceDir, 'data');
  }

  private get statePath(): string {
    return join(this.serviceDir, 'state.json');
  }

  private get envPath(): string {
    return join(this.serviceDir, 'service.env');
  }

  baseUrl(): string {
    if (this.opts.network) return `http://${this.spec.containerName}:${this.spec.containerPort}`;
    return `http://127.0.0.1:${this.spec.loopbackPort}`;
  }

  private async readState(): Promise<SavedState | null> {
    try {
      return JSON.parse(await readFile(this.statePath, 'utf8')) as SavedState;
    } catch {
      return null;
    }
  }

  private async writeState(state: SavedState): Promise<void> {
    await mkdir(this.serviceDir, { recursive: true });
    await writeFile(this.statePath, JSON.stringify(state), { mode: 0o600 });
  }

  async hostFacts(): Promise<LocalServiceHost> {
    const archRaw = await this.engine.architecture().catch(() => 'unknown');
    const arch = normalizeArch(archRaw);
    const total = await this.engine.memoryTotalBytes().catch(() => 0);
    return {
      arch: arch ?? archRaw,
      supported: !!arch && !!this.spec.images[arch],
      cpus: this.host.cpus(),
      memoryTotalBytes: total,
      memoryAvailableBytes: this.host.memoryAvailableBytes(),
      diskFreeBytes: await this.host.diskFreeBytes(this.opts.root),
    };
  }

  private async missingFileBytes(variant: LocalServiceVariantSpec): Promise<number> {
    let missing = 0;
    for (const f of variant.files.filter(isDownload)) {
      const s = await stat(join(this.dataDir, f.path)).catch(() => null);
      if (!s || s.size !== f.bytes) missing += f.bytes;
    }
    return missing;
  }

  async offer(): Promise<LocalServiceOffer> {
    const host = await this.hostFacts();
    if (!host.supported) {
      return {
        id: this.spec.id,
        host,
        variants: [],
        problem: { code: 'unsupported_arch', params: { arch: host.arch } },
      };
    }
    const image = this.spec.images[normalizeArch(host.arch)!]!;
    const imageThere = await this.engine.imagePresent(image.ref).catch(() => false);
    const variants: LocalServiceVariantOffer[] = [];
    const defaultVariant = this.spec.defaultVariant(host);
    for (const v of this.spec.variants) {
      const fileBytes = variantDownloadBytes(v);
      const missing = await this.missingFileBytes(v);
      const downloadBytes = (imageThere ? 0 : image.downloadBytes) + missing;
      const diskNeeded = (imageThere ? 0 : image.diskBytes) + missing;
      let problem: LocalServiceProblem | undefined;
      if (diskNeeded + DISK_MARGIN > host.diskFreeBytes) {
        problem = { code: 'no_disk', params: { needBytes: String(diskNeeded + DISK_MARGIN), freeBytes: String(host.diskFreeBytes) } };
      } else if (host.memoryTotalBytes > 0 && v.memoryBytes > host.memoryAvailableBytes) {
        problem = {
          code: 'no_memory',
          params: { needBytes: String(v.memoryBytes), freeBytes: String(host.memoryAvailableBytes) },
        };
      }
      variants.push({
        id: v.id,
        downloadBytes,
        diskBytes: image.diskBytes + fileBytes,
        memoryBytes: v.memoryBytes,
        ...(v.secondsPerNote ? { secondsPerNote: v.secondsPerNote } : {}),
        recommended: v.id === defaultVariant,
        ...(problem ? { problem } : {}),
      });
    }
    return { id: this.spec.id, host, variants, defaultVariant };
  }

  async status(): Promise<LocalServiceStatus> {
    if (this.job) return { ...this.job.status, steps: this.job.status.steps.map((s) => ({ ...s })) };
    const state = await this.readState();
    if (!state) return this.lastFailure ?? emptyLocalServiceStatus(this.spec.id);
    const container = await this.engine.containerState(this.spec.containerName).catch(() => 'absent' as const);
    if (state.installing) {
      if (this.lastFailure) return this.lastFailure;
      return {
        ...emptyLocalServiceStatus(this.spec.id, 'failed'),
        variant: state.variant,
        problem: { code: 'cancelled' },
        diskBytes: await this.diskBytes(state),
      };
    }
    const base: LocalServiceStatus = {
      ...emptyLocalServiceStatus(this.spec.id, container === 'running' ? 'ready' : 'stopped'),
      variant: state.variant,
      baseUrl: this.baseUrl(),
      diskBytes: await this.diskBytes(state),
      ...(state.installedAt ? { startedAt: state.installedAt } : {}),
    };
    base.steps = base.steps.map((s) => ({ ...s, state: s.id === 'test' ? 'pending' : 'done' }));
    if (container === 'running') {
      const mem = await this.engine.memoryUsageBytes(this.spec.containerName).catch(() => null);
      if (mem) base.memoryBytes = mem;
    }
    return base;
  }

  private async diskBytes(state: SavedState | null): Promise<number> {
    const image = state?.image ? await this.engine.imageSizeBytes(state.image).catch(() => null) : null;
    const declared = image === null ? 0 : await this.declaredImageDiskBytes(state!.image);
    return Math.max(image ?? 0, declared) + (await dirBytes(this.serviceDir));
  }

  private async declaredImageDiskBytes(ref: string): Promise<number> {
    const arch = normalizeArch(await this.engine.architecture().catch(() => 'unknown'));
    const image = arch ? this.spec.images[arch] : undefined;
    return image && image.ref === ref ? image.diskBytes : 0;
  }

  async apiKey(): Promise<string | undefined> {
    return (await this.readState())?.apiKey;
  }

  install(variantId: string, apiKey?: string): LocalServiceStatus {
    if (this.job) throw new LocalServiceError({ code: 'busy' });
    const variant = variantOf(this.spec, variantId);
    if (!variant) throw new Error(`missing or invalid field: variant ${JSON.stringify(variantId)}`);
    const status: LocalServiceStatus = {
      ...emptyLocalServiceStatus(this.spec.id, 'installing'),
      variant: variant.id,
      startedAt: new Date().toISOString(),
    };
    const abort = new AbortController();
    this.lastFailure = null;
    const job = { status, abort, done: Promise.resolve() };
    this.job = job;
    job.done = this.runInstall(job.status, variant, apiKey, abort.signal)
      .then(() => {
        status.phase = 'ready';
        status.baseUrl = this.baseUrl();
      })
      .catch(async (err) => {
        const problem: LocalServiceProblem =
          err instanceof LocalServiceError
            ? err.problem
            : isAbort(err)
              ? { code: 'cancelled' }
              : { code: 'start_failed', params: { message: String(err?.message ?? err).slice(0, 300) } };
        const running = status.steps.find((s) => s.state === 'running');
        if (running) {
          running.state = 'failed';
          if (!problem.step) problem.step = running.id;
        }
        status.phase = 'failed';
        status.problem = problem;
        status.diskBytes = await this.diskBytes(await this.readState()).catch(() => undefined);
        this.lastFailure = { ...status, steps: status.steps.map((s) => ({ ...s })) };
        await this.engine.remove(this.spec.containerName).catch(() => undefined);
      })
      .finally(() => {
        status.updatedAt = new Date().toISOString();
        if (this.job === job) this.job = null;
      });
    return { ...status };
  }

  async waitForJob(): Promise<void> {
    await this.job?.done;
  }

  cancel(): boolean {
    if (!this.job || this.job.status.phase !== 'installing') return false;
    this.job.abort.abort();
    return true;
  }

  private step(status: LocalServiceStatus, id: LocalServiceStepId): LocalServiceStep {
    return status.steps.find((s) => s.id === id)!;
  }

  private async runInstall(
    status: LocalServiceStatus,
    variant: LocalServiceVariantSpec,
    apiKey: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    const offer = await this.offer();
    if (offer.problem) fail(offer.problem.code, undefined, offer.problem.params);
    const pre = offer.variants.find((v) => v.id === variant.id);
    if (pre?.problem) fail(pre.problem.code, undefined, pre.problem.params);
    const image = this.spec.images[normalizeArch(offer.host!.arch)!]!;
    await this.writeState({ variant: variant.id, apiKey, image: image.ref, installing: true });

    const imageStep = this.step(status, 'image');
    imageStep.state = 'running';
    imageStep.totalBytes = image.downloadBytes;
    imageStep.doneBytes = 0;
    if (await this.engine.imagePresent(image.ref)) {
      imageStep.doneBytes = image.downloadBytes;
    } else {
      try {
        await this.engine.pull(
          image.ref,
          (p) => {
            imageStep.totalBytes = Math.max(image.downloadBytes, p.layersTotalBytes);
            imageStep.doneBytes = Math.min(p.doneBytes, imageStep.totalBytes);
          },
          signal,
        );
      } catch (err: any) {
        if (isAbort(err) || signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
        if (err instanceof PullError) fail(err.network ? 'network' : 'pull_failed', 'image', { message: err.message.slice(0, 300) });
        throw err;
      }
      imageStep.doneBytes = imageStep.totalBytes;
    }
    imageStep.state = 'done';

    const filesStep = this.step(status, 'files');
    filesStep.state = 'running';
    filesStep.totalBytes = variantDownloadBytes(variant);
    filesStep.doneBytes = 0;
    await mkdir(this.dataDir, { recursive: true });
    for (const file of variant.files) {
      const target = join(this.dataDir, file.path);
      await mkdir(dirname(target), { recursive: true });
      if (!isDownload(file)) {
        await writeFile(target, file.content);
        continue;
      }
      const existing = await stat(target).catch(() => null);
      if (existing && existing.size === file.bytes) {
        filesStep.doneBytes = (filesStep.doneBytes ?? 0) + file.bytes;
        continue;
      }
      const before: number = filesStep.doneBytes ?? 0;
      await this.download(file, target, (n) => {
        filesStep.doneBytes = before + n;
      }, signal);
      filesStep.doneBytes = before + file.bytes;
    }
    await this.makeReadable(this.serviceDir);
    filesStep.state = 'done';

    const startStep = this.step(status, 'start');
    startStep.state = 'running';
    await this.engine.remove(this.spec.containerName).catch(() => undefined);
    await this.runContainer({ variant: variant.id, apiKey, image: image.ref });
    await this.waitHealthy(apiKey, signal);
    startStep.state = 'done';
    await this.writeState({ variant: variant.id, apiKey, image: image.ref, installedAt: new Date().toISOString(), port: this.spec.containerPort });
    status.diskBytes = await this.diskBytes(await this.readState());
  }

  private async makeReadable(dir: string): Promise<void> {
    await chmod(dir, 0o755).catch(() => undefined);
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await this.makeReadable(p);
      else if (p !== this.statePath && p !== this.envPath) await chmod(p, 0o644).catch(() => undefined);
    }
  }

  private async download(
    file: LocalServiceDownload,
    target: string,
    onBytes: (n: number) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const part = `${target}.part`;
    const have = (await stat(part).catch(() => null))?.size ?? 0;
    let from = have > 0 && have < file.bytes ? have : 0;
    let res: Response;
    try {
      res = await this.fetchImpl(file.url, {
        signal,
        redirect: 'follow',
        ...(from ? { headers: { range: `bytes=${from}-` } } : {}),
      });
    } catch (err: any) {
      if (isAbort(err) || signal.aborted) throw err;
      fail('network', 'files', { message: String(err?.cause?.code ?? err?.message ?? err).slice(0, 200) });
    }
    if (!res.ok || !res.body) fail(res.status >= 500 || res.status === 429 ? 'network' : 'pull_failed', 'files', { message: `HTTP ${res.status}` });
    if (from && res.status !== 206) from = 0;
    const hash = createHash('sha256');
    onBytes(Math.min(from, file.bytes));
    if (from) {
      await pipeline(createReadStream(part, { end: from - 1 }), new Writable({
        write(chunk, _enc, done) {
          hash.update(chunk);
          done();
        },
      }));
    }
    let seen = from;
    const source = Readable.fromWeb(res.body as any);
    source.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      seen += chunk.length;
      onBytes(Math.min(seen, file.bytes));
    });
    try {
      await pipeline(source, createWriteStream(part, from ? { flags: 'r+', start: from } : {}));
    } catch (err: any) {
      if (isAbort(err) || signal.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
      if (isNetworkError(err)) fail('network', 'files', { message: String(err?.message ?? err).slice(0, 200) });
      await rm(part, { force: true });
      throw err;
    }
    const digest = hash.digest('hex');
    if (seen !== file.bytes || digest !== file.sha256) {
      await rm(part, { force: true });
      fail('checksum', 'files', { file: file.path.split('/').pop() ?? file.path });
    }
    await rename(part, target);
  }

  private async runContainer(state: SavedState): Promise<void> {
    const variant = variantOf(this.spec, state.variant)!;
    const env = { ...this.spec.env, ...(state.apiKey && this.spec.apiKeyEnv ? { [this.spec.apiKeyEnv]: state.apiKey } : {}) };
    await mkdir(this.serviceDir, { recursive: true });
    await writeFile(this.envPath, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
    await this.engine.run({
      name: this.spec.containerName,
      image: state.image,
      labels: { ...this.opts.labels, 'ai.teros.local-service': this.spec.id, 'ai.teros.variant': variant.id },
      envFile: this.envPath,
      mounts: [{ source: this.dataDir, target: this.spec.mountPath, readOnly: true }],
      memoryBytes: variant.memoryLimitBytes,
      restart: 'unless-stopped',
      ...(this.opts.network
        ? { network: this.opts.network }
        : { publish: { host: '127.0.0.1', hostPort: this.spec.loopbackPort, containerPort: this.spec.containerPort } }),
    });
  }

  private async waitHealthy(apiKey: string | undefined, signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + this.spec.startTimeoutMs;
    const url = `${this.baseUrl()}${this.spec.healthPath}`;
    const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
    let last = 'no answer';
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
      try {
        const res = await this.fetchImpl(url, { headers, signal: AbortSignal.timeout(3000) });
        if (res.ok) return;
        last = `health answered HTTP ${res.status}`;
      } catch {
        const state = await this.engine.containerState(this.spec.containerName);
        if (state !== 'running') {
          last = state === 'absent' ? 'the container is gone' : 'the container stopped';
          if (state === 'absent') break;
        }
      }
      await new Promise((r) => setTimeout(r, this.opts.healthIntervalMs ?? 1000));
    }
    fail('start_failed', 'start', { message: last });
  }

  async ensure(): Promise<LocalServiceStatus> {
    if (this.job) return this.status();
    const state = await this.readState();
    if (!state || state.installing) return this.status();
    let container = await this.engine.containerState(this.spec.containerName);
    if (container !== 'absent' && state.port !== this.spec.containerPort) {
      await this.engine.remove(this.spec.containerName);
      container = 'absent';
    }
    if (container === 'stopped') await this.engine.start(this.spec.containerName);
    else if (container === 'absent') {
      await this.runContainer(state);
      await this.writeState({ ...state, port: this.spec.containerPort });
    }
    if (container !== 'running') await this.waitHealthy(state.apiKey);
    return this.status();
  }

  async remove(): Promise<{ freedBytes: number }> {
    if (this.job) {
      this.job.abort.abort();
      await this.job.done.catch(() => undefined);
    }
    const state = await this.readState();
    const freedBytes = await this.diskBytes(state);
    await this.engine.remove(this.spec.containerName);
    const image = state?.image ?? Object.values(this.spec.images)[0]?.ref;
    if (image) await this.engine.removeImage(image).catch(() => undefined);
    await rm(this.serviceDir, { recursive: true, force: true });
    this.lastFailure = null;
    return { freedBytes };
  }
}
