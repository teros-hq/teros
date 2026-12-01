/**
 * Tests for the PM2 readiness signal (TER-418, bootstrap/process-manager.ts).
 *
 * The bug it fixes: `ecosystem.prod.config.cjs` asks for `wait_ready: true` but the
 * backend never called `process.send('ready')` → PM2 exhausted `listen_timeout`
 * (10 s) on every restart. The only branch that really matters is the guard: under
 * PM2 there is an IPC channel (`send` defined) and `ready` must be sent; standalone
 * (`tsx` locally) `send` is undefined and it must NOT blow up. A fake `proc` is injected to
 * bite both sides without depending on the real environment.
 */
import { describe, expect, it } from 'bun:test';
import { notifyProcessManagerReady } from '../../../packages/backend/src/bootstrap/process-manager';

describe('notifyProcessManagerReady — señal de readiness a PM2 (TER-418)', () => {
  it('envía exactamente "ready" cuando hay canal IPC (proceso bajo PM2)', () => {
    const calls: unknown[] = [];
    notifyProcessManagerReady({
      send: (m: unknown) => {
        calls.push(m);
        return true;
      },
    });
    expect(calls).toEqual(['ready']);
  });

  it('es no-op (no lanza) sin canal IPC — standalone `tsx src/index.ts`', () => {
    expect(() => notifyProcessManagerReady({ send: undefined })).not.toThrow();
  });

  it('ignora el retorno de send (backpressure del IPC no es un error)', () => {
    const calls: unknown[] = [];
    notifyProcessManagerReady({
      send: (m: unknown) => {
        calls.push(m);
        return false;
      },
    });
    expect(calls).toEqual(['ready']);
  });
});
