import type { LocalServiceProblem, LocalServiceStatus, LocalServiceView } from '@teros/shared';
import { randomBytes } from 'crypto';
import { type LocalServiceAgent, LocalServiceAgentError } from './agent-client';

export interface LocalServiceBinding {
  id: string;
  isActive(): boolean;
  selfTest(params: { baseUrl: string; apiKey: string; variant: string }): Promise<void>;
  activate(params: { baseUrl: string; apiKey: string; variant: string; userId: string }): Promise<void>;
  deactivate(): Promise<void>;
}

export class LocalServiceManagerError extends Error {
  constructor(readonly problem: LocalServiceProblem) {
    super(problem.code);
  }
}

interface TestOverlay {
  state: 'running' | 'done' | 'failed';
  problem?: LocalServiceProblem;
}

interface Pending {
  variant: string;
  apiKey: string;
  userId: string;
}

export class LocalServiceManager {
  private readonly bindings = new Map<string, LocalServiceBinding>();
  private readonly pending = new Map<string, Pending>();
  private readonly tests = new Map<string, TestOverlay>();
  private readonly watchers = new Map<string, Promise<void>>();

  constructor(
    private readonly agent: LocalServiceAgent,
    private readonly opts: { pollMs?: number; maxWaitMs?: number } = {},
  ) {}

  register(binding: LocalServiceBinding): void {
    this.bindings.set(binding.id, binding);
  }

  has(id: string): boolean {
    return this.bindings.has(id);
  }

  private binding(id: string): LocalServiceBinding {
    const b = this.bindings.get(id);
    if (!b) throw new LocalServiceManagerError({ code: 'agent_unreachable', params: { detail: `unknown service ${id}` } });
    return b;
  }

  private overlay(id: string, status: LocalServiceStatus): LocalServiceStatus {
    const test = this.tests.get(id);
    const steps = status.steps.map((s) => ({ ...s }));
    const testStep = steps.find((s) => s.id === 'test');
    const active = this.bindings.get(id)?.isActive() ?? false;
    if (testStep) {
      if (test) testStep.state = test.state;
      else if (status.phase === 'ready' && active) testStep.state = 'done';
    }
    const out: LocalServiceStatus = { ...status, steps };
    if (this.pending.has(id) && (status.phase === 'ready' || status.phase === 'installing')) out.phase = 'installing';
    if (test?.state === 'running') out.phase = 'installing';
    if (test?.state === 'failed' && status.phase === 'ready') {
      out.phase = 'failed';
      out.problem = test.problem;
    }
    return out;
  }

  async view(id: string): Promise<LocalServiceView> {
    const binding = this.binding(id);
    const snap = await this.agent.get(id);
    return { offer: snap.offer, status: this.overlay(id, snap.status), active: binding.isActive() };
  }

  async install(id: string, variant: string, userId: string): Promise<LocalServiceView> {
    const binding = this.binding(id);
    if (this.pending.has(id) || this.tests.get(id)?.state === 'running') {
      throw new LocalServiceManagerError({ code: 'busy' });
    }
    const apiKey = randomBytes(24).toString('hex');
    this.tests.delete(id);
    try {
      await this.agent.install(id, variant, apiKey);
    } catch (err) {
      if (err instanceof LocalServiceAgentError) throw new LocalServiceManagerError(err.problem);
      throw err;
    }
    this.pending.set(id, { variant, apiKey, userId });
    const watcher = this.watch(id, binding).finally(() => this.watchers.delete(id));
    this.watchers.set(id, watcher);
    return this.view(id);
  }

  async waitForInstall(id: string): Promise<void> {
    await this.watchers.get(id);
  }

  private async watch(id: string, binding: LocalServiceBinding): Promise<void> {
    const started = Date.now();
    const maxWait = this.opts.maxWaitMs ?? 6 * 60 * 60 * 1000;
    let misses = 0;
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, this.opts.pollMs ?? 1000));
        let status: LocalServiceStatus;
        try {
          status = (await this.agent.get(id)).status;
          misses = 0;
        } catch {
          if (++misses > 30 || Date.now() - started > maxWait) return;
          continue;
        }
        if (status.phase === 'installing') {
          if (Date.now() - started > maxWait) return;
          continue;
        }
        if (status.phase !== 'ready' || !status.baseUrl) return;
        const pending = this.pending.get(id);
        if (!pending) return;
        await this.testAndActivate(id, binding, status.baseUrl, pending);
        return;
      }
    } finally {
      this.pending.delete(id);
    }
  }

  private async testAndActivate(id: string, binding: LocalServiceBinding, baseUrl: string, pending: Pending): Promise<void> {
    this.tests.set(id, { state: 'running' });
    try {
      await binding.selfTest({ baseUrl, apiKey: pending.apiKey, variant: pending.variant });
    } catch (err: any) {
      this.tests.set(id, {
        state: 'failed',
        problem: { code: 'test_failed', step: 'test', params: { message: String(err?.message ?? err).slice(0, 300) } },
      });
      return;
    }
    try {
      await binding.activate({ baseUrl, apiKey: pending.apiKey, variant: pending.variant, userId: pending.userId });
      this.tests.set(id, { state: 'done' });
    } catch (err: any) {
      this.tests.set(id, {
        state: 'failed',
        problem: { code: 'test_failed', step: 'test', params: { message: String(err?.message ?? err).slice(0, 300) } },
      });
    }
  }

  async cancel(id: string): Promise<LocalServiceView> {
    this.binding(id);
    await this.agent.cancel(id).catch(() => false);
    return this.view(id);
  }

  async remove(id: string): Promise<{ freedBytes: number }> {
    const binding = this.binding(id);
    this.pending.delete(id);
    let result: { freedBytes: number };
    try {
      result = await this.agent.remove(id);
    } catch (err) {
      if (err instanceof LocalServiceAgentError) throw new LocalServiceManagerError(err.problem);
      throw err;
    }
    this.tests.delete(id);
    if (binding.isActive()) await binding.deactivate();
    return result;
  }

  async ensure(id: string): Promise<LocalServiceStatus> {
    this.binding(id);
    return this.agent.ensure(id);
  }

  async boot(log: (msg: string) => void = console.log): Promise<void> {
    for (const binding of this.bindings.values()) {
      if (!binding.isActive()) continue;
      try {
        const status = await this.agent.ensure(binding.id);
        log(`[local-services] ${binding.id}: ${status.phase}`);
      } catch (err: any) {
        log(`[local-services] ${binding.id}: could not start (${err?.problem?.code ?? err?.message ?? err})`);
      }
    }
  }
}
