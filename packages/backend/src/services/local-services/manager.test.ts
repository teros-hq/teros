import { emptyLocalServiceStatus, type LocalServiceStatus } from '@teros/shared';
import { describe, expect, test } from 'bun:test';
import type { LocalServiceAgent } from './agent-client';
import { type LocalServiceBinding, LocalServiceManager } from './manager';

function fakeAgent(sequence: LocalServiceStatus['phase'][]) {
  const calls: string[] = [];
  let i = 0;
  const statusAt = (): LocalServiceStatus => {
    const phase = sequence[Math.min(i, sequence.length - 1)];
    return {
      ...emptyLocalServiceStatus('whisper', phase),
      variant: 'small',
      ...(phase === 'ready' ? { baseUrl: 'http://teros-svc-whisper:8000' } : {}),
    };
  };
  const agent: LocalServiceAgent = {
    async get() {
      const s = statusAt();
      i++;
      return { offer: { id: 'whisper', variants: [] }, status: s };
    },
    async install(_id, variant, apiKey) {
      calls.push(`install ${variant} ${apiKey?.length}`);
      return statusAt();
    },
    async cancel() {
      calls.push('cancel');
      return true;
    },
    async ensure() {
      calls.push('ensure');
      return statusAt();
    },
    async remove() {
      calls.push('remove');
      return { freedBytes: 2_700_000_000 };
    },
  };
  return { agent, calls };
}

function binding(opts: { testFails?: boolean } = {}) {
  let active = false;
  const events: string[] = [];
  const b: LocalServiceBinding = {
    id: 'whisper',
    isActive: () => active,
    async selfTest(p) {
      events.push(`test ${p.baseUrl} ${p.variant}`);
      if (opts.testFails) throw new Error('The test clip came back empty');
    },
    async activate(p) {
      events.push(`activate ${p.userId}`);
      active = true;
    },
    async deactivate() {
      events.push('deactivate');
      active = false;
    },
  };
  return { b, events };
}

describe('LocalServiceManager', () => {
  test('install waits for the agent, runs the self-test, then saves the setting and the row is active', async () => {
    const { agent, calls } = fakeAgent(['installing', 'installing', 'installing', 'ready']);
    const { b, events } = binding();
    const m = new LocalServiceManager(agent, { pollMs: 1 });
    m.register(b);
    const first = await m.install('whisper', 'small', 'u1');
    expect(first.status.phase).toBe('installing');
    expect(calls[0]).toBe('install small 48');
    await m.waitForInstall('whisper');
    expect(events).toEqual(['test http://teros-svc-whisper:8000 small', 'activate u1']);
    const view = await m.view('whisper');
    expect(view.active).toBe(true);
    expect(view.status.phase).toBe('ready');
    expect(view.status.steps.find((s) => s.id === 'test')!.state).toBe('done');
  });

  test('a failed self-test leaves the row failed with the reason and nothing saved', async () => {
    const { agent } = fakeAgent(['ready']);
    const { b, events } = binding({ testFails: true });
    const m = new LocalServiceManager(agent, { pollMs: 1 });
    m.register(b);
    await m.install('whisper', 'small', 'u1');
    await m.waitForInstall('whisper');
    expect(events).toEqual(['test http://teros-svc-whisper:8000 small']);
    const view = await m.view('whisper');
    expect(view.active).toBe(false);
    expect(view.status.phase).toBe('failed');
    expect(view.status.problem).toEqual({
      code: 'test_failed',
      step: 'test',
      params: { message: 'The test clip came back empty' },
    });
  });

  test('remove frees the disk and puts the feature back to not set', async () => {
    const { agent, calls } = fakeAgent(['ready']);
    const { b, events } = binding();
    const m = new LocalServiceManager(agent, { pollMs: 1 });
    m.register(b);
    await m.install('whisper', 'small', 'u1');
    await m.waitForInstall('whisper');
    expect(await m.remove('whisper')).toEqual({ freedBytes: 2_700_000_000 });
    expect(calls).toContain('remove');
    expect(events.at(-1)).toBe('deactivate');
  });

  test('boot starts only the services a feature uses', async () => {
    const { agent, calls } = fakeAgent(['ready']);
    const idle = binding();
    const m = new LocalServiceManager(agent);
    m.register(idle.b);
    await m.boot(() => undefined);
    expect(calls).toEqual([]);
    await idle.b.activate({ baseUrl: '', apiKey: '', variant: 'small', userId: 'u' });
    await m.boot(() => undefined);
    expect(calls).toEqual(['ensure']);
  });
});
