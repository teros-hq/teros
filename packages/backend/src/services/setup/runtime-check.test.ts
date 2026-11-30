import { describe, expect, test } from 'bun:test';
import type { McpCatalogEntry } from '../../types/database';
import { checkAppRuntime, type FeatureCheckDeps, normalizeImage, type RuntimeProbeResult } from './feature-checks';
import { runtimeNeedsOf } from './setup-service';

function app(mcaId: string, name: string, dockerImage?: string, enabled = true): McpCatalogEntry {
  return {
    mcaId,
    name,
    availability: { enabled, multi: false, system: false, hidden: false, role: 'user' },
    ...(dockerImage ? { runtime: { dockerImage } } : {}),
  } as unknown as McpCatalogEntry;
}

const CATALOG = [
  app('mca.perplexity', 'Perplexity AI'),
  app('mca.teros.bash', 'Bash', 'teros/mca-runtime-bash:latest'),
  app('mca.teros.browser', 'Browser', 'teros/mca-runtime-playwright'),
  app('mca.whatsapp', 'WhatsApp', 'teros/mca-runtime-whatsapp:latest'),
  app('mca.off', 'Off', 'teros/mca-runtime-off', false),
];

function deps(probe: (images?: string[]) => Promise<RuntimeProbeResult>, installed: string[]): FeatureCheckDeps {
  return {
    db: {} as any,
    secretsManager: {} as any,
    edition: 'self-hosted',
    userId: 'u1',
    probeRuntime: probe,
    runtimeNeeds: async () => runtimeNeedsOf(CATALOG, new Set(installed)),
    signInMethods: () => ({ password: true, google: false, github: false, microsoft: false }),
    backgroundReady: async () => false,
    memoryReadiness: async () => ({ state: 'not-configured', reason: '' }),
  };
}

function present(...names: string[]) {
  return async (images?: string[]) => ({
    ok: true,
    images: Object.fromEntries((images ?? []).map((i) => [i, names.includes(i)])),
  });
}

describe('runtime needs from the catalog', () => {
  test('the default image always, each enabled custom image once with its apps, required when installed', () => {
    expect(runtimeNeedsOf(CATALOG, new Set(['mca.teros.bash']))).toEqual([
      { image: 'teros/mca-runtime:latest', apps: [], required: true },
      { image: 'teros/mca-runtime-bash:latest', apps: ['Bash'], required: true },
      { image: 'teros/mca-runtime-playwright:latest', apps: ['Browser'], required: false },
      { image: 'teros/mca-runtime-whatsapp:latest', apps: ['WhatsApp'], required: false },
    ]);
    expect(normalizeImage('localhost:5000/teros/x')).toBe('localhost:5000/teros/x:latest');
    expect(normalizeImage('teros/x:1.2')).toBe('teros/x:1.2');
  });
});

describe('app runtime row', () => {
  test('agent answers and every image is there: ready', async () => {
    const all = present(
      'teros/mca-runtime:latest',
      'teros/mca-runtime-bash:latest',
      'teros/mca-runtime-playwright:latest',
      'teros/mca-runtime-whatsapp:latest',
    );
    const row = await checkAppRuntime(deps(all, ['mca.teros.bash']));
    expect(row.state).toBe('ready');
    expect(row.reason).toBeUndefined();
  });

  test('no images at all: broken, names what is missing and the command that gets them', async () => {
    const row = await checkAppRuntime(deps(present(), ['mca.teros.bash']));
    expect(row.state).toBe('broken');
    expect(row.reason).toEqual({
      code: 'runtime_images_missing',
      params: {
        images: 'teros/mca-runtime:latest, teros/mca-runtime-bash:latest (Bash)',
        command: './docker/pull-runtimes.sh',
      },
    });
    expect(row.fix).toEqual({ kind: 'run', where: './docker/pull-runtimes.sh' });
  });

  test('an installed app on an image only a local build makes: the build command', async () => {
    const row = await checkAppRuntime(deps(present('teros/mca-runtime:latest'), ['mca.whatsapp']));
    expect(row.state).toBe('broken');
    expect(row.reason?.params?.images).toBe('teros/mca-runtime-whatsapp:latest (WhatsApp)');
    expect(row.fix).toEqual({ kind: 'run', where: './scripts/build-mca-runtimes.sh' });
  });

  test('images only apps not installed need: still ready, and says which apps would not start', async () => {
    const row = await checkAppRuntime(deps(present('teros/mca-runtime:latest', 'teros/mca-runtime-bash:latest'), ['mca.teros.bash']));
    expect(row.state).toBe('ready');
    expect(row.reason?.code).toBe('runtime_images_optional');
    expect(row.reason?.params?.images).toContain('teros/mca-runtime-playwright:latest (Browser)');
  });

  test('an agent that cannot report images is not called ready', async () => {
    const row = await checkAppRuntime(deps(async () => ({ ok: true, images: null }), []));
    expect(row.state).toBe('missing');
    expect(row.reason?.code).toBe('runtime_images_unknown');
  });

  test('agent unreachable stays broken with its detail', async () => {
    const row = await checkAppRuntime(deps(async () => ({ ok: false, detail: 'not reachable' }), []));
    expect(row).toMatchObject({ state: 'broken', reason: { code: 'runtime_unreachable', params: { detail: 'not reachable' } } });
  });
});
