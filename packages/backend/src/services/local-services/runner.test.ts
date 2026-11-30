import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { LocalServiceSpec } from './catalog';
import { type ContainerState, type DockerEngine, PullError, type RunSpec } from './docker-engine';
import { type HostProbe, LocalServiceRunner } from './runner';

const MODEL = Buffer.from('fake model weights '.repeat(64));
const CONFIG = Buffer.from('{"fake":true}');
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const SPEC: LocalServiceSpec = {
  id: 'fake',
  containerName: 'teros-svc-fake',
  images: { arm64: { ref: 'example.org/fake@sha256:abc', downloadBytes: 1000, diskBytes: 4000 } },
  containerPort: 8000,
  loopbackPort: 10099,
  mountPath: '/models',
  env: { A: '1' },
  apiKeyEnv: 'API_KEY',
  healthPath: '/health',
  apiPath: '/v1',
  startTimeoutMs: 2000,
  variants: [
    {
      id: 'small',
      model: 'fake/small',
      files: [
        { path: 'hub/refs/main', content: 'rev1' },
        { path: 'hub/model.bin', url: 'https://files.example/model.bin', bytes: MODEL.length, sha256: sha(MODEL) },
        { path: 'hub/config.json', url: 'https://files.example/config.json', bytes: CONFIG.length, sha256: sha(CONFIG) },
      ],
      memoryBytes: 500,
      memoryLimitBytes: 2_000_000_000,
      secondsPerNote: 3,
    },
    {
      id: 'big',
      model: 'fake/big',
      files: [],
      memoryBytes: 10_000,
      memoryLimitBytes: 4_000_000_000,
    },
  ],
  defaultVariant: () => 'small',
};

class FakeEngine implements DockerEngine {
  arch = 'aarch64';
  images = new Set<string>();
  state: ContainerState = 'absent';
  runs: RunSpec[] = [];
  starts = 0;
  removedImages: string[] = [];
  pullError: PullError | null = null;
  pullGate: Promise<void> | null = null;
  async architecture() {
    return this.arch;
  }
  async memoryTotalBytes() {
    return 16_000_000_000;
  }
  async imagePresent(ref: string) {
    return this.images.has(ref);
  }
  async imageSizeBytes(ref: string) {
    return this.images.has(ref) ? 4000 : null;
  }
  async pull(ref: string, onProgress: (p: { doneBytes: number; layersTotalBytes: number }) => void, signal?: AbortSignal) {
    onProgress({ doneBytes: 400, layersTotalBytes: 1000 });
    if (this.pullGate) {
      await Promise.race([
        this.pullGate,
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))),
        ),
      ]);
    }
    if (this.pullError) throw this.pullError;
    onProgress({ doneBytes: 1000, layersTotalBytes: 1000 });
    this.images.add(ref);
  }
  async removeImage(ref: string) {
    this.removedImages.push(ref);
    this.images.delete(ref);
  }
  async containerState() {
    return this.state;
  }
  async run(spec: RunSpec) {
    this.runs.push(spec);
    this.state = 'running';
  }
  async start() {
    this.starts++;
    this.state = 'running';
  }
  async remove() {
    this.state = 'absent';
  }
  async memoryUsageBytes() {
    return this.state === 'running' ? 650_000_000 : null;
  }
}

const roomyHost: HostProbe = { cpus: () => 8, memoryAvailableBytes: () => 8_000_000_000, diskFreeBytes: async () => 50_000_000_000 };

function fakeFetch(opts: { failModel?: 'network' | 'corrupt'; healthy?: boolean; key?: string } = {}): typeof fetch {
  return (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/health')) {
      if (opts.healthy === false) throw new TypeError('fetch failed');
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (opts.key && auth !== `Bearer ${opts.key}`) return new Response('Forbidden', { status: 403 });
      return new Response('OK');
    }
    if (url.endsWith('model.bin')) {
      if (opts.failModel === 'network') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
      return new Response(opts.failModel === 'corrupt' ? Buffer.from('x'.repeat(MODEL.length)) : MODEL);
    }
    if (url.endsWith('config.json')) return new Response(CONFIG);
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
}

const roots: string[] = [];
function setup(opts: { engine?: FakeEngine; host?: HostProbe; fetch?: typeof fetch; network?: string | null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'teros-local-svc-'));
  roots.push(root);
  const engine = opts.engine ?? new FakeEngine();
  const runner = new LocalServiceRunner({
    spec: SPEC,
    root,
    engine,
    host: opts.host ?? roomyHost,
    fetchImpl: opts.fetch ?? fakeFetch(),
    network: opts.network === undefined ? 'teros_teros-network' : opts.network,
    healthIntervalMs: 10,
  });
  return { root, engine, runner };
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe('LocalServiceRunner offer', () => {
  test('an unsupported processor gets no sizes and one reason', async () => {
    const engine = new FakeEngine();
    engine.arch = 's390x';
    const { runner } = setup({ engine });
    const offer = await runner.offer();
    expect(offer.variants).toEqual([]);
    expect(offer.problem).toEqual({ code: 'unsupported_arch', params: { arch: 's390x' } });
  });

  test('each size says what it downloads and is disabled with the reason when disk or memory is short', async () => {
    const { runner } = setup({
      host: { cpus: () => 4, memoryAvailableBytes: () => 5000, diskFreeBytes: async () => 50_000_000_000 },
    });
    const offer = await runner.offer();
    const small = offer.variants.find((v) => v.id === 'small')!;
    expect(small.downloadBytes).toBe(1000 + MODEL.length + CONFIG.length);
    expect(small.recommended).toBe(true);
    expect(small.problem).toBeUndefined();
    expect(offer.variants.find((v) => v.id === 'big')!.problem?.code).toBe('no_memory');

    const tight = setup({ host: { ...roomyHost, diskFreeBytes: async () => 1000 } });
    const short = await tight.runner.offer();
    expect(short.variants.every((v) => v.problem?.code === 'no_disk')).toBe(true);
  });
});

describe('LocalServiceRunner install', () => {
  test('pulls the image, downloads and checks the files, starts the container and reports ready', async () => {
    const { runner, engine, root } = setup();
    const first = runner.install('small', 'k'.repeat(32));
    expect(first.phase).toBe('installing');
    await runner.waitForJob();
    const status = await runner.status();
    expect(status.phase).toBe('ready');
    expect(status.baseUrl).toBe('http://teros-svc-fake:8000');
    expect(status.steps.map((s) => [s.id, s.state])).toEqual([
      ['image', 'done'],
      ['files', 'done'],
      ['start', 'done'],
      ['test', 'pending'],
    ]);
    expect(status.memoryBytes).toBe(650_000_000);
    const dir = join(root, 'fake', 'data');
    expect(readFileSync(join(dir, 'hub/model.bin')).equals(MODEL)).toBe(true);
    expect(readFileSync(join(dir, 'hub/refs/main'), 'utf8')).toBe('rev1');
    expect(statSync(join(dir, 'hub/model.bin')).mode & 0o777).toBe(0o644);
    const run = engine.runs[0];
    expect(run.name).toBe('teros-svc-fake');
    expect(run.restart).toBe('unless-stopped');
    expect(run.network).toBe('teros_teros-network');
    expect(run.publish).toBeUndefined();
    expect(run.labels['ai.teros.local-service']).toBe('fake');
    expect(run.mounts).toEqual([{ source: dir, target: '/models', readOnly: true }]);
    const env = readFileSync(run.envFile!, 'utf8');
    expect(env).toContain('API_KEY=' + 'k'.repeat(32));
    expect(statSync(run.envFile!).mode & 0o777).toBe(0o600);
  });

  test('the health check carries the service key, as a keyed server refuses it otherwise', async () => {
    const key = 'q'.repeat(48);
    const { runner } = setup({ fetch: fakeFetch({ key }) });
    runner.install('small', key);
    await runner.waitForJob();
    expect((await runner.status()).phase).toBe('ready');
  });

  test('without a shared network the service is published on loopback only', async () => {
    const { runner, engine } = setup({ network: null });
    runner.install('small');
    await runner.waitForJob();
    expect(engine.runs[0].publish).toEqual({ host: '127.0.0.1', hostPort: 10099, containerPort: 8000 });
    expect((await runner.status()).baseUrl).toBe('http://127.0.0.1:10099');
  });

  test('progress is in bytes against the pinned download size', async () => {
    const engine = new FakeEngine();
    let release!: () => void;
    engine.pullGate = new Promise((r) => (release = r));
    const { runner } = setup({ engine });
    runner.install('small');
    await new Promise((r) => setTimeout(r, 20));
    const mid = await runner.status();
    expect(mid.phase).toBe('installing');
    expect(mid.steps[0]).toEqual({ id: 'image', state: 'running', doneBytes: 400, totalBytes: 1000 });
    expect(() => runner.install('small')).toThrow('busy');
    release();
    await runner.waitForJob();
    expect((await runner.status()).phase).toBe('ready');
  });

  test('no network while downloading the model: failed at files with the network reason, nothing running', async () => {
    const { runner, engine } = setup({ fetch: fakeFetch({ failModel: 'network' }) });
    runner.install('small');
    await runner.waitForJob();
    const status = await runner.status();
    expect(status.phase).toBe('failed');
    expect(status.problem?.code).toBe('network');
    expect(status.problem?.step).toBe('files');
    expect(status.steps.find((s) => s.id === 'files')!.state).toBe('failed');
    expect(engine.state).toBe('absent');
  });

  test('a download cut by the network resumes where it stopped on Try again', async () => {
    const half = Math.floor(MODEL.length / 2);
    const ranges: Array<string | null> = [];
    let cut = true;
    const flaky = (async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (!url.endsWith('model.bin')) return fakeFetch()(input, init);
      const range = (init?.headers as Record<string, string> | undefined)?.range ?? null;
      ranges.push(range);
      if (cut) {
        cut = false;
        const body = new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(MODEL.subarray(0, half)));
            setTimeout(() => c.error(new TypeError('terminated')), 5);
          },
        });
        return new Response(body);
      }
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0);
      return new Response(MODEL.subarray(from), { status: from ? 206 : 200 });
    }) as typeof fetch;
    const { runner, root } = setup({ fetch: flaky });
    runner.install('small');
    await runner.waitForJob();
    const failed = await runner.status();
    expect(failed.problem).toMatchObject({ code: 'network', step: 'files' });
    expect(statSync(join(root, 'fake', 'data', 'hub/model.bin.part')).size).toBe(half);
    runner.install('small');
    await runner.waitForJob();
    expect((await runner.status()).phase).toBe('ready');
    expect(ranges).toEqual([null, `bytes=${half}-`]);
    expect(readFileSync(join(root, 'fake', 'data', 'hub/model.bin')).equals(MODEL)).toBe(true);
  });

  test('a damaged download is refused by its checksum and not kept', async () => {
    const { runner, root } = setup({ fetch: fakeFetch({ failModel: 'corrupt' }) });
    runner.install('small');
    await runner.waitForJob();
    expect((await runner.status()).problem).toEqual({ code: 'checksum', step: 'files', params: { file: 'model.bin' } });
    expect(existsSync(join(root, 'fake', 'data', 'hub/model.bin'))).toBe(false);
    expect(existsSync(join(root, 'fake', 'data', 'hub/model.bin.part'))).toBe(false);
  });

  test('the image cannot be pulled: pull_failed, or network when the registry is unreachable', async () => {
    const engine = new FakeEngine();
    engine.pullError = new PullError('manifest unknown', false);
    const { runner } = setup({ engine });
    runner.install('small');
    await runner.waitForJob();
    expect((await runner.status()).problem).toMatchObject({ code: 'pull_failed', step: 'image' });

    const offline = new FakeEngine();
    offline.pullError = new PullError('dial tcp: lookup ghcr.io: no such host', true);
    const second = setup({ engine: offline });
    second.runner.install('small');
    await second.runner.waitForJob();
    expect((await second.runner.status()).problem).toMatchObject({ code: 'network', step: 'image' });
  });

  test('not enough disk is said before anything is downloaded', async () => {
    const engine = new FakeEngine();
    const { runner } = setup({ engine, host: { ...roomyHost, diskFreeBytes: async () => 10 } });
    runner.install('small');
    await runner.waitForJob();
    const status = await runner.status();
    expect(status.problem?.code).toBe('no_disk');
    expect(engine.images.size).toBe(0);
  });

  test('a service that never answers its health check fails at start', async () => {
    const { runner } = setup({ fetch: fakeFetch({ healthy: false }) });
    runner.install('small');
    await runner.waitForJob();
    expect((await runner.status()).problem).toMatchObject({ code: 'start_failed', step: 'start' });
    const keyed = setup({ fetch: fakeFetch({ key: 'right-key-0123456789' }) });
    keyed.runner.install('small', 'wrong-key-0123456789');
    await keyed.runner.waitForJob();
    expect((await keyed.runner.status()).problem).toEqual({
      code: 'start_failed',
      step: 'start',
      params: { message: 'health answered HTTP 403' },
    });
  }, 10_000);

  test('cancel stops the job and leaves a failed, removable state', async () => {
    const engine = new FakeEngine();
    engine.pullGate = new Promise(() => undefined);
    const { runner } = setup({ engine });
    runner.install('small');
    await new Promise((r) => setTimeout(r, 10));
    expect(runner.cancel()).toBe(true);
    await runner.waitForJob();
    expect((await runner.status()).problem?.code).toBe('cancelled');
  });
});

describe('LocalServiceRunner keeps running and can be undone', () => {
  test('ensure recreates a container that stop.sh removed, and starts a stopped one', async () => {
    const { runner, engine } = setup();
    runner.install('small', 'k'.repeat(32));
    await runner.waitForJob();
    engine.state = 'absent';
    expect((await runner.ensure()).phase).toBe('ready');
    expect(engine.runs).toHaveLength(2);
    expect(readFileSync(engine.runs[1].envFile!, 'utf8')).toContain('API_KEY=' + 'k'.repeat(32));
    engine.state = 'stopped';
    expect((await runner.status()).phase).toBe('stopped');
    await runner.ensure();
    expect(engine.starts).toBe(1);
  });

  test('ensure recreates a running container made by an earlier version on another port', async () => {
    const { runner, engine, root } = setup();
    runner.install('small');
    await runner.waitForJob();
    const statePath = join(root, 'fake', 'state.json');
    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(saved.port).toBe(8000);
    delete saved.port;
    writeFileSync(statePath, JSON.stringify(saved));
    expect((await runner.ensure()).phase).toBe('ready');
    expect(engine.runs).toHaveLength(2);
    expect(JSON.parse(readFileSync(statePath, 'utf8')).port).toBe(8000);
    await runner.ensure();
    expect(engine.runs).toHaveLength(2);
  });

  test('ensure does nothing when nothing is installed', async () => {
    const { runner, engine } = setup();
    expect((await runner.ensure()).phase).toBe('absent');
    expect(engine.runs).toHaveLength(0);
  });

  test('the disk figure counts the unpacked image even when the engine reports only its compressed content', async () => {
    const { runner, engine } = setup();
    runner.install('small');
    await runner.waitForJob();
    engine.imageSizeBytes = async (ref: string) => (engine.images.has(ref) ? 1000 : null);
    const disk = (await runner.status()).diskBytes!;
    expect(disk).toBeGreaterThanOrEqual(4000 + MODEL.length);
    const out = await runner.remove();
    expect(out.freedBytes).toBe(disk);
  });

  test('a measured image larger than the catalog figure wins', async () => {
    const { runner, engine } = setup();
    runner.install('small');
    await runner.waitForJob();
    engine.imageSizeBytes = async (ref: string) => (engine.images.has(ref) ? 9000 : null);
    expect((await runner.status()).diskBytes!).toBeGreaterThanOrEqual(9000 + MODEL.length);
  });

  test('remove stops it, deletes the image and the files, and says how much it freed', async () => {
    const { runner, engine, root } = setup();
    runner.install('small');
    await runner.waitForJob();
    const before = (await runner.status()).diskBytes!;
    expect(before).toBeGreaterThan(4000 + MODEL.length);
    const out = await runner.remove();
    expect(out.freedBytes).toBe(before);
    expect(engine.state).toBe('absent');
    expect(engine.removedImages).toEqual(['example.org/fake@sha256:abc']);
    expect(existsSync(join(root, 'fake'))).toBe(false);
    expect((await runner.status()).phase).toBe('absent');
  });
});
