import { DEFAULT_TEROS_EDITION, emptyLocalServiceStatus } from '@teros/shared';
import { afterEach, describe, expect, test } from 'bun:test';
import type { Server } from 'http';
import { createContainerAgentServer } from '../container-agent-server';
import { createLocalServiceAgent, LocalServiceAgentError } from './agent-client';
import { createLocalServiceRunners } from './agent-setup';
import { LocalServiceError, type LocalServiceRunner } from './runner';

const TOKEN = 'secret-token-0123456789abcdef';
const servers: Server[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
});

function fakeRunner(calls: string[]): LocalServiceRunner {
  return {
    offer: async () => ({ id: 'whisper', variants: [], defaultVariant: 'small' }),
    status: async () => emptyLocalServiceStatus('whisper'),
    install: (variant: string, apiKey?: string) => {
      calls.push(`install ${variant} ${apiKey}`);
      if (variant === 'busy') throw new LocalServiceError({ code: 'busy' });
      return emptyLocalServiceStatus('whisper', 'installing');
    },
    cancel: () => {
      calls.push('cancel');
      return true;
    },
    ensure: async () => {
      calls.push('ensure');
      return emptyLocalServiceStatus('whisper', 'ready');
    },
    remove: async () => {
      calls.push('remove');
      return { freedBytes: 123 };
    },
  } as unknown as LocalServiceRunner;
}

async function start(localServices?: Record<string, LocalServiceRunner>): Promise<string> {
  const server = createContainerAgentServer({
    backend: {} as any,
    token: TOKEN,
    agentId: 'agent-test',
    ...(localServices ? { localServices } : {}),
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

describe('container-agent local service routes', () => {
  test('the backend client reaches every route behind the token', async () => {
    const calls: string[] = [];
    const url = await start({ whisper: fakeRunner(calls) });
    const agent = createLocalServiceAgent({ url, token: TOKEN });
    expect((await agent.get('whisper')).offer.defaultVariant).toBe('small');
    expect((await agent.install('whisper', 'small', 'a'.repeat(48))).phase).toBe('installing');
    expect(await agent.cancel('whisper')).toBe(true);
    expect((await agent.ensure('whisper')).phase).toBe('ready');
    expect(await agent.remove('whisper')).toEqual({ freedBytes: 123 });
    expect(calls).toEqual([`install small ${'a'.repeat(48)}`, 'cancel', 'ensure', 'remove']);
  });

  test('a busy service answers 409 with its reason', async () => {
    const url = await start({ whisper: fakeRunner([]) });
    const agent = createLocalServiceAgent({ url, token: TOKEN });
    const err = await agent.install('whisper', 'busy').catch((e) => e);
    expect(err).toBeInstanceOf(LocalServiceAgentError);
    expect(err.problem).toEqual({ code: 'busy' });
  });

  test('no token, a wrong key shape or an unknown service are refused', async () => {
    const url = await start({ whisper: fakeRunner([]) });
    expect((await fetch(`${url}/v1/services/whisper`)).status).toBe(401);
    const bad = await fetch(`${url}/v1/services/whisper/install`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ variant: 'small', apiKey: 'has spaces; rm -rf' }),
    });
    expect(bad.status).toBe(400);
    expect((await fetch(`${url}/v1/services/ollama`, { headers: { authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });

  test('an agent without local services answers 404 and the client says the agent cannot run them', async () => {
    const url = await start();
    const err = await createLocalServiceAgent({ url, token: TOKEN }).get('whisper').catch((e) => e);
    expect(err.problem.code).toBe('agent_unreachable');
  });

  test('an agent that does not answer is reported as unreachable', async () => {
    const err = await createLocalServiceAgent({ url: 'http://127.0.0.1:1', token: TOKEN }).get('whisper').catch((e) => e);
    expect(err.problem).toEqual({ code: 'agent_unreachable' });
  });
});

describe('agent setup', () => {
  test.if(DEFAULT_TEROS_EDITION === 'cloud')('an agent of the private tree with no TEROS_EDITION is a cloud agent: no local services', () => {
    expect(createLocalServiceRunners({ VOLUMES_BASE_PATH: '/data/volumes' }, {} as any)).toBeUndefined();
  });

  test('cloud agents get no local services at all', () => {
    expect(createLocalServiceRunners({ TEROS_EDITION: 'cloud', VOLUMES_BASE_PATH: '/data/volumes' }, {} as any)).toBeUndefined();
  });

  test('self-hosted agents keep downloads under the volumes folder, on the compose network when the backend is a container', () => {
    const runners = createLocalServiceRunners(
      { TEROS_EDITION: 'self-hosted', VOLUMES_BASE_PATH: '/home/me/.teros/data/volumes', BACKEND_CONTAINER_NAME: 'teros-backend' },
      {} as any,
    )!;
    expect(Object.keys(runners)).toEqual(['whisper']);
    expect(runners.whisper.serviceDir).toBe('/home/me/.teros/data/volumes/services/whisper');
    expect(runners.whisper.baseUrl()).toBe('http://teros-svc-whisper:10013');
    const pm2 = createLocalServiceRunners({ TEROS_EDITION: 'self-hosted', VOLUMES_BASE_PATH: '/srv/volumes' }, {} as any)!;
    expect(pm2.whisper.baseUrl()).toBe('http://127.0.0.1:10031');
  });
});
