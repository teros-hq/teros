import { describe, expect, it, mock } from 'bun:test';
import { executeToolViaHttp } from '../../src/services/mca-manager.tools';

/**
 * Validates the stale-map self-healing in executeToolViaHttp: when the target
 * container is unreachable (CONNECTION_FAILED — idle-killed on the execution
 * host, OOM, agent restart), the stale entries are dropped, the MCA is
 * respawned once, and the call is retried — instead of surfacing "fetch
 * failed" to the user for a full idle window (2026-07-06 prod incident).
 */
describe('executeToolViaHttp stale-map self-healing', () => {
  const APP_ID = 'app_selfheal';

  function connectionFailedError() {
    const err: any = new Error('fetch failed');
    err.code = 'CONNECTION_FAILED';
    err.statusCode = 503;
    return err;
  }

  function buildManaged(status = 'ready') {
    return {
      appId: APP_ID,
      mcaId: 'mca.teros.core',
      containerKey: APP_ID,
      status,
      lastUsed: new Date(),
    } as any;
  }

  function buildHarness(opts: { respawnStatus?: string; retrySucceeds?: boolean } = {}) {
    const staleClient = {
      callTool: mock(async () => {
        throw connectionFailedError();
      }),
    } as any;
    const freshClient = {
      callTool: mock(async () => {
        if (opts.retrySucceeds === false) throw connectionFailedError();
        return { success: true, result: 'healed' };
      }),
    } as any;

    const mcas = new Map([[APP_ID, buildManaged()]]);
    const httpClients = new Map([[APP_ID, staleClient]]);
    const stop = mock(async () => {});
    const getOrSpawn = mock(async () => {
      const fresh = buildManaged(opts.respawnStatus ?? 'ready');
      mcas.set(APP_ID, fresh);
      httpClients.set(APP_ID, freshClient);
      return fresh;
    });

    const ctx = {
      mcas,
      httpClients,
      config: { serverPort: 10001 },
      containerManager: { touch: () => {}, stop },
      containerBackendHost: 'localhost',
      getOrSpawn,
    } as any;

    return { ctx, staleClient, freshClient, stop, getOrSpawn };
  }

  it('drops stale state, respawns once and retries successfully', async () => {
    const { ctx, staleClient, freshClient, stop, getOrSpawn } = buildHarness();

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, staleClient, { userId: 'user_1' });

    expect(result.isError).toBe(false);
    expect(result.output).toBe('healed');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(getOrSpawn).toHaveBeenCalledTimes(1);
    expect(staleClient.callTool).toHaveBeenCalledTimes(1);
    expect(freshClient.callTool).toHaveBeenCalledTimes(1);
  });

  it('does NOT loop: a second CONNECTION_FAILED after the respawn surfaces the error', async () => {
    const { ctx, staleClient, getOrSpawn } = buildHarness({ retrySucceeds: false });

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, staleClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('fetch failed');
    expect(getOrSpawn).toHaveBeenCalledTimes(1); // one respawn attempt, no loop
  });

  it('surfaces the error when the respawn does not reach ready', async () => {
    const { ctx, staleClient, freshClient } = buildHarness({ respawnStatus: 'error' });

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, staleClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(freshClient.callTool).not.toHaveBeenCalled();
  });

  it('[MCASIG-AC-6] a respawn refused for an old runtime returns that cause, not the transport error', async () => {
    const { ctx, staleClient, freshClient } = buildHarness();
    ctx.getOrSpawn = mock(async () => {
      throw new Error('MCA runtime for mca.teros.core is older than this backend (auth revision 1, needs 2): pull the MCA runtime images of this release and try again');
    });

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, staleClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('older than this backend');
    expect(result.output).not.toContain('fetch failed');
    expect(freshClient.callTool).not.toHaveBeenCalled();
  });

  it('[MCASIG-AC-6] a respawn that ends in error returns its last error', async () => {
    const { ctx, staleClient } = buildHarness();
    ctx.getOrSpawn = mock(async () => ({ ...buildManaged('error'), lastError: 'MCA runtime for mca.teros.core is older than this backend' }));

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, staleClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('older than this backend');
  });

  function signatureRejectedError(code = 'UNAUTHORIZED') {
    const err: any = new Error(
      'Request signature verification failed. This request is not authorized for this container.',
    );
    err.code = code;
    err.statusCode = 403;
    return err;
  }

  it('[MCACONN-AC-4] a 403 UNAUTHORIZED from a container that is not ours respawns once and retries', async () => {
    const { ctx, freshClient, stop, getOrSpawn } = buildHarness();
    const strangerClient = { callTool: mock(async () => { throw signatureRejectedError(); }) } as any;
    ctx.httpClients.set(APP_ID, strangerClient);

    const result = await executeToolViaHttp(ctx, buildManaged(), 'get-tree', {}, strangerClient, { userId: 'user_1' });

    expect(result.isError).toBe(false);
    expect(result.output).toBe('healed');
    expect(stop).toHaveBeenCalledWith(APP_ID);
    expect(getOrSpawn).toHaveBeenCalledTimes(1);
    expect(freshClient.callTool).toHaveBeenCalledTimes(1);
  });

  it('[MCACONN-AC-4] a second 403 after the respawn is returned, with one respawn only', async () => {
    const { ctx, getOrSpawn } = buildHarness();
    const strangerClient = { callTool: mock(async () => { throw signatureRejectedError(); }) } as any;
    ctx.getOrSpawn = mock(async () => {
      const fresh = buildManaged();
      ctx.mcas.set(APP_ID, fresh);
      ctx.httpClients.set(APP_ID, strangerClient);
      return fresh;
    });

    const result = await executeToolViaHttp(ctx, buildManaged(), 'get-tree', {}, strangerClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('signature verification failed');
    expect(ctx.getOrSpawn).toHaveBeenCalledTimes(1);
    expect(getOrSpawn).not.toHaveBeenCalled();
  });

  it('[MCACONN-AC-4] a 403 with another code does not respawn', async () => {
    const { ctx, getOrSpawn } = buildHarness();
    const forbiddenClient = { callTool: async () => { throw signatureRejectedError('FORBIDDEN'); } } as any;

    const result = await executeToolViaHttp(ctx, buildManaged(), 'get-tree', {}, forbiddenClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(getOrSpawn).not.toHaveBeenCalled();
  });

  it('does not attempt healing for non-connection errors', async () => {
    const { ctx, getOrSpawn } = buildHarness();
    const plainClient = {
      callTool: async () => {
        throw new Error('tool exploded');
      },
    } as any;

    const result = await executeToolViaHttp(ctx, buildManaged(), 'list-catalog', {}, plainClient, { userId: 'user_1' });

    expect(result.isError).toBe(true);
    expect(result.output).toContain('tool exploded');
    expect(getOrSpawn).not.toHaveBeenCalled();
  });
});
