/**
 * Integration test — mca.teros.terminal E2E + coexistence with the terminal window
 *
 * Exercises the COMPLETE wiring with a real MCA process (no MCA mocks):
 *
 *   MCA process (bun, HTTP transport)
 *     ├─ WS /mca?appId&token → McaConnectionManager (TestServer bridge)
 *     │    └─ admin_request terminal.* → WsRouter → terminal domain → PtyManager
 *     └─ HTTP /tools/call ← McaHttpClient (this test, as the backend does)
 *
 * Coverage:
 *   1. Smoke of the 7 tools: create → write/read → wait-for (python3 REPL) →
 *      send-key (ctrl-d) → destroy, with list verifying the lifecycle.
 *   2. Coexistence: a "UI" client (authenticated /ws WebSocket) subscribes to the
 *      SAME terminalId created by the MCA and receives terminal_output live,
 *      writes to the session (terminal.input) and receives terminal_exit on destroy.
 *   3. No session dies on its own: the lifecycle sweep does not destroy an
 *      inactive session (it sleeps; see tests/unit/terminal-sleep.test.ts).
 *   4. Authz: sessions from other workspaces are invisible/untouchable via tools.
 *
 * PTYs: scripted FAKES injected into the REAL PtyManager (via the same seam
 * _setupAndStore the unit tests use). Reason: under bun, node-pty dies at
 * ~15ms intermittently (bun fd lifecycle with node-pty — under
 * node it works). The PTY is the only fake piece: everything else (MCA process,
 * WS bridge, handlers, manager, pubsub, UI client) is real code. The path
 * with real PTYs (host + docker) is validated in scripts/smoke-terminal-mca.ts,
 * which runs with node/tsx (see that script's header).
 *
 * The HMAC signature of /tools/call is disabled in the MCA process
 * (MCA_REQUIRE_SIGNATURE=false): it is transport auth backend→MCA, and the
 * real authorization (workspace-sovereign) is exercised through the WS bridge.
 *
 * SKIP in CI: MCA process spawn + Docker (same criteria as mca-large-input).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execSync } from 'node:child_process';
import { McaHttpClient } from '../../src/services/mca-http-client';
import { PtyManager } from '../../src/services/pty-manager';
import type { McaManager } from '../../src/services/mca-manager';
import {
  createTestServer,
  type TestServerInstance,
  type TestWebSocketClient,
} from '@teros/testing';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

// Random port per run — an MCA from a previous run (or its TIME_WAIT)
// must not prevent this one from starting (EADDRINUSE would silently kill the MCA process).
const MCA_PORT = 13_000 + Math.floor(Math.random() * 900);
const MCA_URL = `http://127.0.0.1:${MCA_PORT}`;
const MCA_ENTRY = new URL('../../../../mcas/mca.teros.terminal/src/index.ts', import.meta.url).pathname;

const OWNER_EMAIL = 'owner@terminal.test';
// MockAuthHandler: email → user:test_<localPart>
const OWNER_ID = 'user:test_owner';
const WORKSPACE_ID = 'work_terminal_test';

// appId suffix = last 8 chars after 'app_' — determines the name of the
// Docker container that ensureContainerRunning looks for (mca-teros-bash-<suffix>).
const TERMINAL_APP_ID = 'app_termmca00000001';
const CONTAINER_NAME = `mca-teros-bash-${TERMINAL_APP_ID.replace('app_', '').slice(-8)}`;

const EXEC_CONTEXT = {
  userId: OWNER_ID,
  workspaceId: WORKSPACE_ID,
  appId: TERMINAL_APP_ID,
} as const;

const SKIP_IN_CI = process.env.CI === 'true' || process.env.SKIP_MCA_INTEGRATION === 'true';
const DOCKER_AVAILABLE = (() => {
  if (SKIP_IN_CI) return false;
  try {
    execSync('docker info', { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch {
    return false;
  }
})();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Scripted fake PTY — reproduces the node-pty contract PtyManager uses
// (onData/onExit/write/resize/kill/pid) with a small stateful shell:
// echo → output; python3 → REPL with '>>>' prompt; ctrl-d → back to bash.
// ---------------------------------------------------------------------------

interface FakePty {
  pid: number;
  writes: string[];
  killed: boolean;
  emitData(data: string): void;
  emitExit(code?: number): void;
}

function makeScriptedPty(): FakePty {
  const dataListeners: Array<(d: string) => void> = [];
  const exitListeners: Array<(e: { exitCode: number }) => void> = [];
  const state = { mode: 'bash' as 'bash' | 'python', writes: [] as string[], killed: false };
  // Prompts as COMPLETE LINES (trailing \r\n): the PtyManager buffer is
  // line-buffered and waitFor/read only see complete lines. (real python leaves
  // '>>> ' pending without a newline — the match would arrive with the next output;
  // the fake simplifies it so the smoke flow is deterministic.)
  const BASH_PROMPT = 'agent@teros:~$';

  const pty: FakePty = {
    pid: 424242,
    writes: state.writes,
    get killed() {
      return state.killed;
    },
    emitData(data) {
      for (const cb of dataListeners) cb(data);
    },
    emitExit(code = 0) {
      for (const cb of exitListeners) cb({ exitCode: code });
    },
  };

  // Contrato node-pty que consume PtyManager/_setupAndStore:
  ;(pty as any).onData = (cb: (d: string) => void) => dataListeners.push(cb);
  ;(pty as any).onExit = (cb: (e: { exitCode: number }) => void) => exitListeners.push(cb);
  ;(pty as any).resize = () => {};
  ;(pty as any).kill = () => {
    state.killed = true;
    // node-pty emits exit asynchronously
    setTimeout(() => pty.emitExit(0), 0);
  };
  ;(pty as any).write = (data: string) => {
    state.writes.push(data);
    for (const chunk of data.split('\r')) {
      const line = chunk.replace(/\n/g, '');
      if (state.mode === 'python') {
        if (line === '\x04') {
          // REPL EOF: python ends (exit), the bash prompt comes back
          state.mode = 'bash';
          pty.emitData('\r\nexit\r\n' + BASH_PROMPT + '\r\n');
        } else if (line.length > 0) {
          pty.emitData(`${line}\r\nNone\r\n>>>\r\n`);
        }
      } else if (line === 'python3' || line === 'python') {
        state.mode = 'python';
        pty.emitData(`${line}\r\nPython 3.11.2 (fake) [pty-test] on linux\r\nType "help" for more information.\r\n>>>\r\n`);
      } else if (line.startsWith('echo ')) {
        pty.emitData(`${line}\r\n${line.slice(5)}\r\n` + BASH_PROMPT + '\r\n');
      } else if (line.length > 0) {
        pty.emitData(`${line}\r\n` + BASH_PROMPT + '\r\n');
      }
    }
  };

  return pty;
}

/**
 * Replaces the manager's create/createHost with a version that injects scripted
 * PTYs (same _setupAndStore seam as the unit tests). Returns a
 * terminalId → fake registry for assertions and manual output push.
 */
function installFakePtyFactory(manager: PtyManager) {
  const fakes = new Map<string, FakePty>();
  const spawnFake = (terminalId: string, containerId: string, ownerWorkspaceId: string | undefined) => {
    if (fakes.has(terminalId)) return; // create() es no-op si existe (contrato real)
    const fake = makeScriptedPty();
    fakes.set(terminalId, fake);
    (manager as any)._setupAndStore(terminalId, fake, containerId, ownerWorkspaceId);
    // bash prints its prompt on startup — the fake does too (exercises the
    // output buffering from the very start)
    fake.emitData('agent@teros:~$\r\n');
  };
  (manager as any).create = (terminalId: string, containerId: string, _cols: number, _rows: number, owner?: string) =>
    spawnFake(terminalId, containerId, owner);
  (manager as any).createHost = (terminalId: string, _cols: number, _rows: number, owner?: string) =>
    spawnFake(terminalId, 'host', owner);
  return fakes;
}

// ---------------------------------------------------------------------------
// WS helpers (same pattern as feedback-handlers.test.ts)
// ---------------------------------------------------------------------------

async function wsAction(client: TestWebSocketClient, action: string, data: Record<string, unknown>): Promise<any> {
  const requestId = `req_${Math.random().toString(36).slice(2, 8)}`;
  client.send({ type: 'request', requestId, action, data });
  const response = await client.waitFor(
    (msg: any) => (msg.type === 'response' || msg.type === 'error') && msg.requestId === requestId,
    8000,
  );
  if (response.type === 'error') {
    throw new Error(`${action} failed: ${response.code} — ${response.error ?? response.message}`);
  }
  return response.data;
}

// ---------------------------------------------------------------------------
// MCA tool-call helper (el test hace de backend: McaHttpClient → /tools/call)
// ---------------------------------------------------------------------------

let mcaHttp: McaHttpClient;

async function callTool(tool: string, args: Record<string, unknown> = {}): Promise<any> {
  const result = await mcaHttp.callTool(tool, args, EXEC_CONTEXT as any, { timeout: 45_000 });
  if (!result.success) {
    throw new Error(`tool ${tool} failed: ${JSON.stringify(result.error ?? result)}`);
  }
  const r: any = result.result;
  // Tools answer the model in text and scripts in structuredContent (MCA 1.2.0).
  if (r && typeof r === 'object' && r.structuredContent) return r.structuredContent;
  if (r && typeof r === 'object' && Array.isArray(r.content)) {
    const text = r.content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n');
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return r;
}

/**
 * Polls terminal-read until the buffer contains `pattern` (the PTY output
 * is async; a single read may land before the command echo).
 */
async function readUntil(terminalId: string, pattern: string | RegExp, timeoutMs = 15_000): Promise<string> {
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern);
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const res = await callTool('terminal-read', { terminalId });
    last = res.output ?? '';
    if (re.test(last)) return last;
    await sleep(150);
  }
  throw new Error(`readUntil: pattern ${pattern} not found within ${timeoutMs}ms. Last output:\n${last}`);
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('mca.teros.terminal E2E (proceso MCA real + bridge WS + PtyManager real)', () => {
  let server: TestServerInstance;
  let uiClient: TestWebSocketClient;
  let mcaProcess: ReturnType<typeof Bun.spawn> | null = null;
  let ptyManager: PtyManager;
  let fakes: Map<string, FakePty>;

  beforeAll(async () => {
    if (SKIP_IN_CI) {
      console.log('[terminal-mca] Skipping in CI');
      return;
    }

    // ── Docker: ensureContainerRunning (warmup + docker ps by appId suffix)
    // looks for a container with this name even though the PTY is scripted — we
    // bring it up so terminal.create completes its real flow.
    execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: 'ignore' });
    // --entrypoint sleep: the image requires /app/mca mounted in its entrypoint
    // and would exit instantly (docker ps only lists RUNNING containers).
    execSync(
      `docker run -d --name ${CONTAINER_NAME} --entrypoint sleep ${process.env.TERMINAL_TEST_IMAGE ?? 'teros/mca-runtime-bash:latest'} infinity`,
      { stdio: 'ignore', timeout: 60_000 },
    );

    // ── REAL PtyManager with scripted PTYs (see header: bun+node-pty is flaky)
    // The proxy forwards ALL broadcasts to the TestServer's real pubsub — the
    // terminal_output/terminal_exit streaming to the UI is real code.
    const pubsubProxy = {
      broadcasts: [] as Array<{ topic: string; event: Record<string, unknown> }>,
      broadcastToTopic(topic: string, event: Record<string, unknown>) {
        this.broadcasts.push({ topic, event });
        server.pubSubService?.broadcastToTopic(topic, event);
      },
    };
    ptyManager = new PtyManager(pubsubProxy as any);
    fakes = installFakePtyFactory(ptyManager);

    // ── McaManager mock ONLY for the terminal.create warmup
    // (bash_bash → the domain expects { output, isError }; the real container
    // is not brought up here because the PTYs are scripted).
    const mcaManager = {
      executeTool: async (toolName: string) => {
        if (toolName === 'bash_bash') return { output: 'warmup-ok', isError: false };
        return { output: `unknown tool ${toolName}`, isError: true };
      },
    } as unknown as McaManager;

    server = await createTestServer({
      enableNavbarStack: true,
      enableMcaBridge: true,
      ptyManager,
      mcaManager,
      mockResponses: [{ text: 'mock' }],
    });

    // ── Seed: active workspace + owner + terminal MCA app (shape of createWorkspaceApp)
    const { db } = server;
    await db.collection('workspaces').insertOne({
      workspaceId: WORKSPACE_ID,
      ownerId: OWNER_ID,
      name: 'Terminal Test Workspace',
      status: 'active',
      members: [{ userId: OWNER_ID, role: 'admin', addedAt: new Date() }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('workspace_members').insertOne({
      workspaceId: WORKSPACE_ID,
      userId: OWNER_ID,
      role: 'admin',
      status: 'active',
    });
    // The userService.hasAccess() gate (accessGranted) applies to EVERY WS request
    // from UI clients — without this doc, the handler answers ACCESS_DENIED without
    // a requestId and the client waits for the response until the timeout.
    // The MCA path (admin_request) does not go through this gate, which is why only
    // the coexistence-with-UI part failed.
    await db.collection('users').insertOne({
      userId: OWNER_ID,
      email: OWNER_EMAIL,
      accessGranted: true,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('apps').insertOne({
      appId: TERMINAL_APP_ID,
      mcaId: 'mca.teros.terminal',
      ownerId: WORKSPACE_ID,
      ownerType: 'workspace',
      name: 'terminal',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // admin_request only lets through the manifest actions (backend.actions,
    // synced to mca_catalog by sync-mcas) — the TestServer does not sync.
    await db.collection('mca_catalog').insertOne({ mcaId: 'mca.teros.terminal', backendActions: ['terminal.*'] });

    // ── Spawn of the real MCA process (HTTP transport + WS bridge to the TestServer)
    const token = server.mcaConnectionManager!.registerPendingConnection(
      TERMINAL_APP_ID,
      'mca.teros.terminal',
      WORKSPACE_ID,
    );
    const wsUrl = `ws://127.0.0.1:${server.port}/mca?appId=${TERMINAL_APP_ID}`;
    mcaProcess = Bun.spawn(['bun', 'run', MCA_ENTRY], {
      env: {
        ...process.env,
        PORT: String(MCA_PORT),
        MCA_WS_URL: wsUrl,
        MCA_WS_SECRET: token,
        MCA_APP_ID: TERMINAL_APP_ID,
        MCA_REQUIRE_SIGNATURE: 'false',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    // Drain pipes (without this, a full pipe blocks the MCA process)
    const drain = async (stream: ReadableStream<Uint8Array> | undefined) => {
      if (!stream) return;
      const reader = stream.getReader();
      try { while (!(await reader.read()).done) {} } catch { /* proceso terminado */ }
    };
    void drain(mcaProcess.stdout);
    void drain(mcaProcess.stderr);

    // Wait for the MCA /health
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${MCA_URL}/health`);
        if (res.ok) break;
      } catch { /* not ready yet */ }
      await sleep(200);
    }

    mcaHttp = new McaHttpClient({ baseUrl: MCA_URL });

    // ── Authenticated "UI" client (the user's terminal window)
    uiClient = await server.createClient();
    await uiClient.authenticate(OWNER_EMAIL);
  }, 60_000);

  afterAll(async () => {
    mcaProcess?.kill();
    uiClient?.close();
    await server?.close();
    if (!SKIP_IN_CI) {
      try {
        execSync(`docker rm -f ${CONTAINER_NAME} 2>/dev/null || true`, { stdio: 'ignore' });
      } catch { /* best-effort */ }
    }
  });

  // =========================================================================
  // 1. E2E smoke of the 7 tools (the agent flow)
  // =========================================================================

  it('-health-check: MCA conectado al bridge WS y terminal.list operativo', async () => {
    if (SKIP_IN_CI) return;
    // The MCA WS connects lazily on the FIRST backendAction — and the
    // health-check early-returns 'degraded' without connecting when
    // isWsConnected() is false. We force the connection with terminal-list
    // (harmless: it lists sessions) and then the health-check sees the live WS.
    const deadline = Date.now() + 15_000;
    let connected = false;
    while (Date.now() < deadline) {
      try {
        await callTool('terminal-list');
        connected = true;
        break;
      } catch { /* MCA arrancando o WS aún no conectado */ }
      await sleep(300);
    }
    expect(connected).toBe(true);

    const health = await callTool('-health-check');
    expect(health?.status).toBe('ready'); // sin issues → WS al backend operativo
  }, 20_000);

  it('terminal-create sin app bash (descubrimiento activo) → error claro y accionable (T-001)', async () => {
    if (SKIP_IN_CI) return;

    // Mounts a minimal HTTP callback emulating /mca/callback/:appId/resources/workspaces/:id/apps
    // responding WITHOUT the mca.teros.bash app. With callbackUrl present, the MCA
    // runs discovery for real and must fail BEFORE terminal.create
    // with an actionable message (not the generic INTERNAL_ERROR of T-001).
    const { createServer } = await import('node:http');
    const fakeCallback = createServer((req, res) => {
      if (req.url?.includes('/resources/workspaces/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ apps: [] })); // workspace sin bash
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => fakeCallback.listen(0, '127.0.0.1', resolve));
    const callbackPort = (fakeCallback.address() as { port: number }).port;

    try {
      const result = await mcaHttp.callTool(
        'terminal-create',
        {},
        { ...EXEC_CONTEXT, callbackUrl: `http://127.0.0.1:${callbackPort}/mca/callback/${TERMINAL_APP_ID}` } as any,
        { timeout: 15_000 },
      );

      expect(result.success).toBe(false);
      const message = String(result.error?.message ?? '');
      expect(message).toContain('mca.teros.bash');
      expect(message).toMatch(/requires the Bash app/i);
      // And NOT the generic error the catalog translated to 'Ocurrió un error inesperado'
      expect(message).not.toMatch(/Container .* not found after warmup/);
    } finally {
      await new Promise((resolve) => fakeCallback.close(resolve));
    }
  }, 20_000);

  it('terminal-create con app bash en estado no-active → mensaje de estado, no "instala Bash" (T-003)', async () => {
    if (SKIP_IN_CI) return;

    // Same as the T-001 test but the callback returns a bash app in
    // 'error' status — the message must name the current status and NOT ask
    // to install the app (which is already installed).
    const { createServer } = await import('node:http');
    const fakeCallback = createServer((req, res) => {
      if (req.url?.includes('/resources/workspaces/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            apps: [
              {
                appId: 'app_bash_error',
                mcaId: 'mca.teros.bash',
                status: 'error',
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => fakeCallback.listen(0, '127.0.0.1', resolve));
    const callbackPort = (fakeCallback.address() as { port: number }).port;

    try {
      const result = await mcaHttp.callTool(
        'terminal-create',
        {},
        { ...EXEC_CONTEXT, callbackUrl: `http://127.0.0.1:${callbackPort}/mca/callback/${TERMINAL_APP_ID}` } as any,
        { timeout: 15_000 },
      );

      expect(result.success).toBe(false);
      const message = String(result.error?.message ?? '');
      // Status-specific message: it names the app, the status and asks to try again
      expect(message).toContain('mca.teros.bash');
      expect(message).toContain('"error"');
      expect(message).toMatch(/installed in this workspace/i);
      expect(message).toMatch(/try again/i);
      // And NOT the "instala Bash" message (that app is already installed)
      expect(message).not.toMatch(/requires the Bash app .* to be installed/i);
      expect(message).not.toMatch(/Install the Bash app/i);
      // And NOT the backend's raw INTERNAL_ERROR
      expect(message).not.toMatch(/Container .* not found after warmup/);
    } finally {
      await new Promise((resolve) => fakeCallback.close(resolve));
    }
  }, 20_000);

  it('terminal-create con app bash en standby → pasa el appId para que el backend haga warmup (T-003)', async () => {
    if (SKIP_IN_CI) return;

    // standby is recoverable: the backend forces a spawn with bash_bash in
    // ensureContainerRunning. The MCA must pass the appId of the bash app in
    // standby (not raise an error nor fall back) so the warmup happens.
    const { createServer } = await import('node:http');
    const standbyAppId = 'app_bash_standby';
    const fakeCallback = createServer((req, res) => {
      if (req.url?.includes('/resources/workspaces/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            apps: [
              {
                appId: standbyAppId,
                mcaId: 'mca.teros.bash',
                status: 'standby',
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => fakeCallback.listen(0, '127.0.0.1', resolve));
    const callbackPort = (fakeCallback.address() as { port: number }).port;

    try {
      // The domain will look for the mca-teros-bash-<suffix of app_bash_standby> container
      // after the warmup — since it does not exist in the test environment, terminal.create
      // will fail with the backend error, NOT with an MCA message. What
      // we validate here is that the MCA does NOT raise its own error (neither "instala
      // Bash" nor "estado standby") — it lets the call through to the backend.
      const result = await mcaHttp.callTool(
        'terminal-create',
        {},
        { ...EXEC_CONTEXT, callbackUrl: `http://127.0.0.1:${callbackPort}/mca/callback/${TERMINAL_APP_ID}` } as any,
        { timeout: 15_000 },
      );

      // Had the MCA raised its own error, success=false with a message
      // like "requires the Bash app" or "current status is". The error we
      // expect here is the backend one (container lookup), which proves the
      // standby app's appId reached terminal.create.
      if (!result.success) {
        const message = String(result.error?.message ?? '');
        expect(message).not.toMatch(/requires the Bash app/i);
        expect(message).not.toMatch(/current status is/i);
      }
      // If success=true (environments where the warmup resolves a real container),
      // that is fine too: the point is that the MCA did not block the call.
    } finally {
      await new Promise((resolve) => fakeCallback.close(resolve));
    }
  }, 20_000);

  it('smoke: create → list → write/read → wait-for(REPL) → send-key(ctrl-d) → destroy', async () => {
    if (SKIP_IN_CI) return;

    // ── terminal-create: returns a terminalId and the session shows up in terminal-list
    const created = await callTool('terminal-create', { cols: 100, rows: 30 });
    expect(created.terminalId).toMatch(/^term_/);
    expect(created.status).toBe('ready');
    // Without an HTTP callbackUrl (the test does not mount the backend callback) the MCA cannot
    // discover the workspace's mca.teros.bash app → it falls back
    // best-effort (its own appId) and the domain looks for the container by that
    // suffix. bashAppResolved=false here is NOT the degenerate path of T-001:
    // with discovery available and no bash, terminal-create raises a
    // clear error (see the 'sin app bash → error descriptivo' test below).
    expect(created.bashAppResolved).toBe(false);
    const terminalId = created.terminalId as string;

    const listed = await callTool('terminal-list');
    const session = (listed.sessions ?? []).find((s: any) => s.terminalId === terminalId);
    expect(session).toBeDefined();
    expect(session.alive).toBe(true);
    expect(session.ownerWorkspaceId).toBe(WORKSPACE_ID);
    expect(session.lifecycle).toBe('awake');

    // ── terminal-write + terminal-read: echo hello → "hello" in the buffer
    await callTool('terminal-write', { terminalId, text: 'echo hello' });
    const readAfterEcho = await readUntil(terminalId, /^hello$/m);
    expect(readAfterEcho).toContain('hello');

    // ── terminal-wait-for: REPL python3 → matchea el prompt >>>
    await callTool('terminal-write', { terminalId, text: 'python3' });
    const wait = await callTool('terminal-wait-for', {
      terminalId,
      pattern: '>>>',
      timeoutMs: 10_000,
    });
    expect(wait.matched).toBe(true);
    expect(wait.output).toContain('>>>'); // la tool expone el texto como 'output'
    expect(wait.cursor).toBeGreaterThan(0);

    // ── terminal-send-key: ctrl-d leaves the REPL (EOF) → the bash prompt returns
    const key = await callTool('terminal-send-key', { terminalId, key: 'ctrl-d' });
    expect(key.sent).toBe(true);
    expect(key.sequence).toBe('\\x04');
    // The bash prompt reappears AFTER the '>>>' cursor
    const backToBash = await callTool('terminal-wait-for', {
      terminalId,
      pattern: '\\$\\s*$',
      since: wait.cursor,
      timeoutMs: 10_000,
    });
    expect(backToBash.matched).toBe(true);

    // ── terminal-destroy: the session disappears from terminal-list
    const destroyed = await callTool('terminal-destroy', { terminalId });
    expect(destroyed.destroyed).toBe(true);
    await sleep(200);
    const afterDestroy = await callTool('terminal-list');
    expect((afterDestroy.sessions ?? []).find((s: any) => s.terminalId === terminalId)).toBeUndefined();

    // Idempotente: destruir dos veces → alreadyGone (TERMINAL_NOT_FOUND mapeado)
    const again = await callTool('terminal-destroy', { terminalId });
    // Destroy is idempotent: PtyManager.destroy is a silent no-op for
    // nonexistent sessions (a domain design decision for the interactive
    // UX), so the backend answers ok:true and the tool returns
    // destroyed:true WITHOUT alreadyGone (that branch requires a backend error
    // that is not emitted today).
    expect(again.destroyed).toBe(true);
    expect(again.alreadyGone).toBeUndefined();
  }, 45_000);

  // =========================================================================
  // 1b. T-004: wait-for does not match the command's own echo nor old lines
  // =========================================================================

  it('T-004: write+wait-for inmediato espera al output REAL, no al eco del comando', async () => {
    if (SKIP_IN_CI) return;

    const created = await callTool('terminal-create');
    const terminalId = created.terminalId as string;

    // Audit reproduction: the pattern appears literally in the command
    // line → the fake PTY echoes it (like a real TTY). Before the fix the
    // wait-for resolved instantly against the echo; now it must ignore it and
    // match only the later output.
    const writeRes = await callTool('terminal-write', { terminalId, text: 'echo AUDIT-WAITFOR-OK' });
    // terminal-write now exposes the post-write cursor (chainable with since=)
    expect(typeof writeRes.cursor).toBe('number');

    const wait = await callTool('terminal-wait-for', {
      terminalId,
      pattern: 'AUDIT-WAITFOR-OK',
      timeoutMs: 10_000,
    });
    expect(wait.matched).toBe(true);
    // The match is the OUTPUT line ('AUDIT-WAITFOR-OK' alone), not the echo
    // line ('echo AUDIT-WAITFOR-OK') nor the prompt with the command.
    expect(wait.output).toBe('AUDIT-WAITFOR-OK');
    expect(wait.output).not.toContain('echo');

    await callTool('terminal-destroy', { terminalId });
  }, 30_000);

  it('T-004: wait-for sin since no matchea ocurrencias previas al último write', async () => {
    if (SKIP_IN_CI) return;

    const created = await callTool('terminal-create');
    const terminalId = created.terminalId as string;

    // First occurrence of the pattern (command + output already in the buffer):
    await callTool('terminal-write', { terminalId, text: 'echo MARKER' });
    await readUntil(terminalId, /^MARKER$/m);

    // Second command whose output does NOT contain the pattern: the wait-for that follows
    // must not rescue the old 'MARKER' (nor the echo of 'echo MARKER') —
    // it waits for a NEW occurrence.
    await callTool('terminal-write', { terminalId, text: 'echo OTHER' });
    const waitPromise = callTool('terminal-wait-for', {
      terminalId,
      pattern: '^MARKER$',
      timeoutMs: 8_000,
    });

    // Let the wait-for register and the output of 'echo OTHER' arrive;
    // if the bug existed, it would have already resolved against the old buffer.
    await sleep(500);
    await callTool('terminal-write', { terminalId, text: 'echo MARKER' });

    const wait = await waitPromise;
    expect(wait.matched).toBe(true);
    expect(wait.output).toBe('MARKER');
    // The match is AFTER the second write (a new line index, not the old one)
    expect(wait.lineIndex).toBeGreaterThan(0);

    await callTool('terminal-destroy', { terminalId });
  }, 30_000);

  // =========================================================================
  // 2. Coexistence: the UI terminal window sees the MCA session
  // =========================================================================

  it('convivencia: la UI se suscribe al terminalId del MCA, ve output en vivo, escribe y recibe terminal_exit', async () => {
    if (SKIP_IN_CI) return;

    const created = await callTool('terminal-create');
    const terminalId = created.terminalId as string;

    // The UI subscribes to the SAME session (same terminalId — that is how the
    // frontend opens the TerminalWindow).
    const sub = await wsAction(uiClient, 'terminal.subscribe', { terminalId });
    expect(sub.terminalId).toBe(terminalId);
    expect(sub.topic).toBe(`terminal:${terminalId}`);

    // The MCA writes → the UI receives the output LIVE (streaming, no read)
    const outputPromise = uiClient.waitFor(
      (msg: any) => msg.type === 'terminal_output' && msg.terminalId === terminalId && String(msg.data ?? '').includes('UI_SEES_THIS'),
      10_000,
    );
    await callTool('terminal-write', { terminalId, text: 'echo UI_SEES_THIS' });
    const output = await outputPromise;
    expect(output.terminalId).toBe(terminalId);
    expect(output.data).toContain('UI_SEES_THIS');

    // The UI writes (terminal.input = the user's keystrokes) → the MCA
    // buffer reflects the effect of the command typed by the UI.
    await wsAction(uiClient, 'terminal.input', { terminalId, data: 'echo FROM_UI\r' });
    const mcaView = await readUntil(terminalId, /FROM_UI/);
    expect(mcaView).toContain('FROM_UI');

    // The MCA destroys → the UI receives terminal_exit
    const exitPromise = uiClient.waitFor(
      (msg: any) => msg.type === 'terminal_exit' && msg.terminalId === terminalId,
      10_000,
    );
    await callTool('terminal-destroy', { terminalId });
    const exit = await exitPromise;
    expect(exit.terminalId).toBe(terminalId);
    expect(exit.exitCode).toBe(0);
  }, 30_000);

  it('convivencia: terminal.read de la UI (cursor) y terminal.status comparten el buffer del MCA', async () => {
    if (SKIP_IN_CI) return;

    const created = await callTool('terminal-create');
    const terminalId = created.terminalId as string;
    await callTool('terminal-write', { terminalId, text: 'echo SHARED_BUFFER' });
    await readUntil(terminalId, /SHARED_BUFFER/);

    // The UI reads the SAME buffer via WS (terminal.read) — same terminalId.
    const uiRead = await wsAction(uiClient, 'terminal.read', { terminalId });
    expect(uiRead.output).toContain('SHARED_BUFFER');
    expect(uiRead.cursor).toBeGreaterThan(0);

    // terminal.status (introspection the UI can use when reconnecting)
    const status = await wsAction(uiClient, 'terminal.status', { terminalId });
    expect(status.status.terminalId).toBe(terminalId);
    expect(status.status.alive).toBe(true);
    expect(status.status.ownerWorkspaceId).toBe(WORKSPACE_ID);
    expect(status.status.lifecycle).toBe('awake');

    // Incremental read with cursor: only new output
    await callTool('terminal-write', { terminalId, text: 'echo SECOND_LINE' });
    await readUntil(terminalId, /SECOND_LINE/);
    const incremental = await wsAction(uiClient, 'terminal.read', {
      terminalId,
      since: uiRead.cursor,
    });
    expect(incremental.output).toContain('SECOND_LINE');
    expect(incremental.output).not.toContain('SHARED_BUFFER');

    await callTool('terminal-destroy', { terminalId });
  }, 30_000);

  // =========================================================================
  // 3. No session dies on its own (they sleep; details in terminal-sleep.test.ts)
  // =========================================================================

  it('lifecycle: el sweep nunca destruye una sesión inactiva (sin terminal_exit)', async () => {
    if (SKIP_IN_CI) return;

    const events: Array<Record<string, unknown>> = [];
    const idle = new PtyManager({
      broadcastToTopic: (topic: string, event: Record<string, unknown>) => events.push(event),
    } as any, { freezeAfterMs: 300 });
    installFakePtyFactory(idle);
    const terminalId = `term_idle_${Date.now().toString(36)}`;
    idle.createHost(terminalId, 80, 24, WORKSPACE_ID);

    await sleep(400);
    (idle as any)._lifecycleSweep(Date.now() + 24 * 3600_000);
    await sleep(50);
    expect(events.find((e) => e.type === 'terminal_exit')).toBeUndefined();
    expect(idle.has(terminalId)).toBe(true);
    expect(idle.list().find((s) => s.terminalId === terminalId)!.lifecycle).toBe('awake');
  }, 15_000);

  // =========================================================================
  // 4. Bridge authz: the workspace rules (the MCA cannot touch sessions of others)
  // =========================================================================

  it('authz: una sesión de OTRO workspace es invisible e intocable vía las tools del MCA', async () => {
    if (SKIP_IN_CI) return;

    const foreignId = `term_foreign_${Date.now().toString(36)}`;
    ptyManager.createHost(foreignId, 80, 24, 'work_other_workspace');

    const listed = await callTool('terminal-list');
    expect((listed.sessions ?? []).find((s: any) => s.terminalId === foreignId)).toBeUndefined();

    let err: any;
    try {
      await callTool('terminal-read', { terminalId: foreignId });
    } catch (e) {
      err = e;
    }
    // The bridge propagates the WsRouter userMessage; the code travels in .code
    expect(String(err?.message ?? err)).toMatch(/FORBIDDEN_TERMINAL|No access to terminal/i);

    ptyManager.destroy(foreignId);
  }, 15_000);
});
