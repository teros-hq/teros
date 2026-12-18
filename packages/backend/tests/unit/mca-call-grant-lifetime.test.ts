/**
 * A tool call's grant lives only while the call runs: it is revoked when the
 * call ends, however it ends, covers the whole call budget (every attempt and
 * backoff), and never outlives 15 minutes. It never appears in plain text in the backend logs.
 *
 * @spec AAHOST-REQ-13
 */

import { afterEach, describe, expect, it, setSystemTime, spyOn } from 'bun:test';
import { Readable } from 'node:stream';
import pino from 'pino';
import { createServer, type Server } from 'node:http';
import { executeToolViaHttp } from '../../src/services/mca-manager.tools';
import { McaHttpClient } from '../../src/services/mca-http-client';
import * as grants from '../../src/services/mca-call-grants';

const { issueMcaCallGrant, resolveMcaCallGrant } = grants;
const redactMcaCallGrants = (text: string): string => (grants as any).redactMcaCallGrants(text);
import { createMcaCallbackRoutes } from '../../src/routes/mca-callback-routes';
import { logger } from '../../src/lib/logger';

const ctx = () =>
  ({
    mcas: new Map(),
    httpClients: new Map(),
    config: { serverPort: 10001 },
    containerManager: { touch: () => {} },
    containerBackendHost: 'localhost',
  }) as any;
const managed = () => ({ appId: 'app_1', mcaId: 'mca.notes', containerKey: 'app_1', lastUsed: new Date() }) as any;

function client(run: (grant: string) => Promise<unknown>, budgetMs = 510_000) {
  const seen: string[] = [];
  return {
    seen,
    http: {
      callBudgetMs: () => budgetMs,
      callTool: async (_tool: string, _args: unknown, execution: { callbackUrl: string }) => {
        const grant = execution.callbackUrl.split('/mca/callback/')[1];
        seen.push(grant);
        return run(grant);
      },
    } as any,
  };
}

describe('[AAHOST-AC-25] the call grant lives only while its tool call runs', () => {
  afterEach(() => setSystemTime());

  it('is valid during the call and revoked once it returns', async () => {
    let during: unknown;
    const c = client(async (grant) => {
      during = resolveMcaCallGrant(grant);
      return { success: true, result: 'ok' };
    });
    await executeToolViaHttp(ctx(), managed(), 'note', {}, c.http, { userId: 'user_1' });
    expect(during).toMatchObject({ appId: 'app_1', userId: 'user_1' });
    expect(resolveMcaCallGrant(c.seen[0])).toBeNull();
  });

  it('is revoked when the call fails or throws', async () => {
    const failed = client(async () => ({ success: false, error: { code: 'X', message: 'no' } }));
    await executeToolViaHttp(ctx(), managed(), 'note', {}, failed.http, { userId: 'user_1' });
    expect(resolveMcaCallGrant(failed.seen[0])).toBeNull();

    const thrown = client(async () => {
      throw new Error('connect ECONNREFUSED');
    });
    await executeToolViaHttp(ctx(), managed(), 'note', {}, thrown.http, { userId: 'user_1' });
    expect(resolveMcaCallGrant(thrown.seen[0])).toBeNull();
  });

  it('expires with the call\'s whole budget if the call somehow outlives it', async () => {
    let afterTimeout: unknown = 'unset';
    const c = client(async (grant) => {
      setSystemTime(new Date(Date.now() + 2_000));
      afterTimeout = resolveMcaCallGrant(grant);
      return { success: true, result: 'ok' };
    }, 1_000);
    await executeToolViaHttp(ctx(), managed(), 'note', {}, c.http, { userId: 'user_1' });
    expect(afterTimeout).toBeNull();
  });

  it('covers a retry after the first attempt times out, with a real McaHttpClient', async () => {
    let attempts = 0;
    const seenOnRetry: unknown[] = [];
    const server: Server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        attempts++;
        const grant = String(JSON.parse(body).context.callbackUrl).split('/mca/callback/')[1];
        if (attempts === 1) {
          setTimeout(() => res.destroyed || res.end(), 1_000);
          return;
        }
        seenOnRetry.push(resolveMcaCallGrant(grant));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, result: 'ok' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (server.address() as { port: number }).port;
      const http = new McaHttpClient({ baseUrl: `http://127.0.0.1:${port}`, timeout: 200 });
      const out = await executeToolViaHttp(ctx(), managed(), 'note', {}, http, { userId: 'user_1' });
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(seenOnRetry[0]).toMatchObject({ appId: 'app_1', userId: 'user_1' });
      expect(out.isError).toBe(false);
    } finally {
      server.closeAllConnections?.();
      server.close();
    }
  });

  it('the call budget is every attempt at its timeout plus the longest backoff between them', () => {
    const http = new McaHttpClient({ baseUrl: 'http://127.0.0.1:1', timeout: 200 }) as any;
    expect(http.callBudgetMs?.()).toBe(200 * 4 + 3 * 10_000);
  });

  it('never outlives 15 minutes, whatever the budget asked', () => {
    const start = Date.now();
    const grant = issueMcaCallGrant({ appId: 'app_1', userId: 'user_1' }, 60 * 60 * 1000);
    setSystemTime(new Date(start + 14 * 60 * 1000));
    expect(resolveMcaCallGrant(grant)).not.toBeNull();
    setSystemTime(new Date(start + 15 * 60 * 1000 + 1));
    expect(resolveMcaCallGrant(grant)).toBeNull();
  });
});

describe('[AAHOST-AC-25] the call grant never appears in plain text in backend logs', () => {
  it('redacts every grant in a text', () => {
    const grant = issueMcaCallGrant({ appId: 'app_1', userId: 'user_1' });
    const out = redactMcaCallGrants(`POST /mca/callback/${grant}/resources/agents and ${grant}`);
    expect(out).not.toContain(grant);
    expect(out).toBe('POST /mca/callback/call_[redacted]/resources/agents and call_[redacted]');
  });

  it('the MCA callback route logs the request without the grant', async () => {
    const grant = issueMcaCallGrant({ appId: 'app_1', userId: 'user_1' });
    const stream = (logger as any)[pino.symbols.streamSym];
    const lines: string[] = [];
    const write = spyOn(stream, 'write').mockImplementation((line: string) => {
      lines.push(String(line));
      return true;
    });
    const logs = spyOn(console, 'log').mockImplementation(() => {});
    const warns = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const routes = createMcaCallbackRoutes({
        db: { collection: () => ({ findOne: async () => null }) },
        containerManager: { verifyCallbackToken: () => false, getInfo: () => undefined, touch() {} },
      } as any);
      const url = `/mca/callback/${grant}/resources/agents`;
      const req = Readable.from([Buffer.from('{}')]) as any;
      req.method = 'POST';
      req.url = url;
      req.headers = {};
      const res: any = { writeHead: () => res, end: () => {} };
      await routes(req, res, url);
    } finally {
      write.mockRestore();
      logs.mockRestore();
      warns.mockRestore();
    }
    const text = lines.join('') + logs.mock.calls.flat().join(' ') + warns.mock.calls.flat().join(' ');
    expect(lines.length).toBeGreaterThan(0);
    expect(text).toContain('call_[redacted]');
    expect(text).not.toContain(grant);
  });
});

describe('[AAHOST-AC-25] the HTTP edge logs an MCA callback without its grant', () => {
  it('prints call_[redacted] in place of the grant', async () => {
    const { createHttpHandler } = await import('../../src/bootstrap/http-server');
    const grant = issueMcaCallGrant({ appId: 'app_1', userId: 'user_1' });
    const handler = createHttpHandler({
      adminRoutes: async () => false,
      boardRoutes: async () => false,
      automateRoutes: async () => false,
      mcaCallbackRoutes: async (_req: unknown, res: any) => {
        res.writeHead(204);
        res.end();
        return true;
      },
      providerOAuthRoutes: async () => false,
      g2Routes: async () => false,
      authHandler: {},
      mcaAuthHandler: {},
      githubWebhookHandler: {},
      appWebhookHandler: {},
      flowWebhookHandler: {},
      uploadHandler: {},
      mediaHandler: {},
      fileHandler: {},
      shareHandler: {},
      eventHandler: {},
      mcaEventSubscriptionService: {},
      sessionManager: {},
      mcaManager: null,
      db: {},
    } as any);
    const logs = spyOn(console, 'log').mockImplementation(() => {});
    try {
      const req = Readable.from([]) as any;
      req.method = 'POST';
      req.url = `/mca/callback/${grant}/resources/agents`;
      req.headers = { host: 'localhost' };
      req.socket = { remoteAddress: '127.0.0.1' };
      const res: any = { headersSent: false, setHeader() {}, getHeader() {}, writeHead: () => res, end() {} };
      await handler(req, res);
      const text = logs.mock.calls.flat().join(' ');
      expect(text).toContain('[HTTP] Received MCA callback: POST /mca/callback/call_[redacted]/resources/agents');
      expect(text).not.toContain(grant);
    } finally {
      logs.mockRestore();
    }
  });
});
