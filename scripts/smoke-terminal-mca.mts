/**
 * @todo nira - 2026-10-19: OBSOLETE — this smoke validates the host-PTY mode, which was
 * removed with mca.teros.admin.bash on 2026-10-19 (replaced by Teros Remote).
 * It no longer runs: terminal.create has no createHost branch. Rewrite it for container
 * mode or delete it. It is kept only as a reference.
 *
 * E2E smoke test for the mca.teros.terminal MCA with a REAL PTY (node-pty).
 *
 * Why a separate script when tests/integration/terminal-mca.test.ts exists?
 * The integration suite runs under bun, and bun + node-pty is unstable: host
 * PTYs die after ~15-20ms (fd lifecycle bug under bun).
 * This script runs under node/tsx, where node-pty is stable, and validates the
 * full flow against real /bin/bash PTYs (host mode, without Docker):
 *
 *   1. The real MCA process connects to the backend's WS bridge
 *   2. A host PTY is only for a system admin in their own session: the agent
 *      (bridge, owner ctx) CANNOT open it, nor read it, nor see it in the list
 *   3. The system admin UI (TERMINAL_HOST_PTY=1): create → write → read →
 *      python3 → waitFor('>>>') → ctrl-d → live output → destroy
 *
 * Usage:  npx tsx scripts/smoke-terminal-mca.ts
 * Requires: local MongoDB (packages/backend/.env.test) and python3 on the host.
 */

import { spawn } from 'node:child_process';
import { config as dotenvConfig } from 'dotenv';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
dotenvConfig({ path: join(ROOT, 'packages', 'backend', '.env.test') });
// The terminal domain reads the kill switch when it registers (createTestServer).
process.env.TERMINAL_HOST_PTY = '1';
// A "secret" in the backend env that the host PTY must not inherit.
process.env.SMOKE_BACKEND_SECRET = 'must-not-leak';

import { createTestServer, type TestServerInstance, type TestWebSocketClient } from '@teros/testing';
import { PtyManager } from '../packages/backend/src/services/pty-manager';
import { McaHttpClient } from '../packages/backend/src/services/mca-http-client';
import type { McaManager } from '../packages/backend/src/services/mca-manager';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const MCA_PORT = 13_100 + Math.floor(Math.random() * 800);
const MCA_URL = `http://127.0.0.1:${MCA_PORT}`;
const MCA_ENTRY = join(ROOT, 'mcas', 'mca.teros.terminal', 'src', 'index.ts');

const OWNER_EMAIL = 'owner@terminal-smoke.test';
const OWNER_ID = 'user:test_owner'; // MockAuthHandler: email → user:test_<localPart>
const WORKSPACE_ID = 'work_terminal_smoke';
const TERMINAL_APP_ID = 'app_termmcasmoke0001';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function step(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let mcaHttp: McaHttpClient;

// Execution context that the MCA SDK requires on /tools/call (the real authz
// happens in the backend through the WS bridge, not here).
const EXEC_CONTEXT = {
  userId: OWNER_ID,
  workspaceId: WORKSPACE_ID,
  appId: TERMINAL_APP_ID,
} as const;

/** Calls an MCA tool over HTTP and parses the JSON content. */
async function callTool<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await mcaHttp.callTool(name, args, EXEC_CONTEXT as any, { timeout: 45_000 });
  if (!result.success) {
    throw new Error(`tool ${name} failed: ${JSON.stringify(result.error ?? result)}`);
  }
  const r: any = result.result;
  // MCA 1.2.0: text for the model, the data as structuredContent.
  if (r && typeof r === 'object' && r.structuredContent) return r.structuredContent as T;
  if (r && typeof r === 'object' && Array.isArray(r.content)) {
    const text = r.content.filter((c: any) => c?.type === 'text').map((c: any) => c.text).join('\n');
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as unknown as T;
    }
  }
  return r as T;
}

/** UI-style WS request against the TestServer. */
async function wsAction(client: TestWebSocketClient, action: string, data: unknown): Promise<any> {
  const requestId = `req_${Math.random().toString(36).slice(2)}`;
  client.send({ type: 'request', requestId, action, data });
  const response = await client.waitFor(
    (msg: any) =>
      (msg.type === 'response' || msg.type === 'error') && msg.requestId === requestId,
    10_000,
  );
  if (response.type === 'error') {
    throw new Error(`${action} failed: ${response.code} — ${response.error ?? response.message}`);
  }
  return response.data; // the WsRouter envelope wraps the result in data
}

/** Reads from the terminal (via the UI) until the buffer contains the pattern (with retries). */
async function readUntil(client: TestWebSocketClient, terminalId: string, re: RegExp, timeoutMs = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const r = await wsAction(client, 'terminal.read', { terminalId });
    last = String(r.output ?? '');
    if (re.test(last)) return last;
    await sleep(250);
  }
  throw new Error(`readUntil: patrón ${re} no apareció. Último output: ${JSON.stringify(last.slice(-400))}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  console.log('=== Smoke E2E mca.teros.terminal (PTY real, modo host, sin Docker) ===\n');

  // ── REAL PtyManager: under node, node-pty is stable (under bun it dies after ~15ms)
  const ptyManager = new PtyManager({
    broadcastToTopic(topic: string, event: Record<string, unknown>) {
      server.pubSubService?.broadcastToTopic(topic, event);
    },
  } as any);

  // McaManager mock only for the terminal.create warmup (it never gets
  // used in host mode, but the domain requires it in its constructor).
  const mcaManager = {
    executeTool: async (toolName: string) => ({ output: `mock ${toolName}`, isError: false }),
  } as unknown as McaManager;

  let server: TestServerInstance | undefined;
  let uiClient: TestWebSocketClient | undefined;
  let mcaProcess: ReturnType<typeof spawn> | undefined;

  try {
    server = await createTestServer({
      enableNavbarStack: true,
      enableMcaBridge: true,
      ptyManager,
      mcaManager,
      mockResponses: [{ text: 'mock' }],
    });
    console.log(`TestServer en :${server.port} (mongo: ${server.db.databaseName})`);

    // ── Seed: workspace + system admin owner (accessGranted) + app with mcaId
    // admin.bash → terminal.create enters HOST mode (createHost, real
    // /bin/bash) only for the admin's UI session, never through the MCA bridge.
    const { db } = server;
    await db.collection('workspaces').insertOne({
      workspaceId: WORKSPACE_ID,
      ownerId: OWNER_ID,
      name: 'Terminal Smoke Workspace',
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
    await db.collection('users').insertOne({
      userId: OWNER_ID,
      email: OWNER_EMAIL,
      role: 'admin',
      accessGranted: true,
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await db.collection('apps').insertOne({
      appId: TERMINAL_APP_ID,
      mcaId: 'mca.teros.admin.bash', // ← turns on host mode in terminal.create
      ownerId: WORKSPACE_ID,
      ownerType: 'workspace',
      name: 'terminal-smoke',
      status: 'active',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // admin_request only lets through the manifest actions (backend.actions,
    // synced to mca_catalog by sync-mcas) — the TestServer does not sync.
    await db.collection('mca_catalog').insertOne({ mcaId: 'mca.teros.terminal', backendActions: ['terminal.*'] });

    // ── Spawn of the real MCA process + WS bridge
    const token = server.mcaConnectionManager!.registerPendingConnection(
      TERMINAL_APP_ID,
      'mca.teros.terminal',
      WORKSPACE_ID,
    );
    const wsUrl = `ws://127.0.0.1:${server.port}/mca?appId=${TERMINAL_APP_ID}`;
    mcaProcess = spawn('bun', ['run', MCA_ENTRY], {
      env: {
        ...process.env,
        PORT: String(MCA_PORT),
        MCA_WS_URL: wsUrl,
        MCA_WS_SECRET: token,
        MCA_APP_ID: TERMINAL_APP_ID,
        MCA_REQUIRE_SIGNATURE: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    mcaProcess.stdout!.on('data', () => {}); // drain: without this the process blocks
    mcaProcess.stderr!.on('data', () => {});

    // Wait for the MCA HTTP server to respond
    let mcaUp = false;
    for (let i = 0; i < 50 && !mcaUp; i++) {
      try {
        const res = await fetch(`${MCA_URL}/health`);
        if (res.ok) mcaUp = true;
      } catch { /* arrancando */ }
      if (!mcaUp) await sleep(200);
    }
    step('MCA process arrancado (HTTP health OK)', mcaUp);
    if (!mcaUp) throw new Error('el proceso MCA no arrancó');

    mcaHttp = new McaHttpClient({ baseUrl: MCA_URL });

    // The MCA WS connects lazily on the first backendAction — force it with
    // terminal-list (the health-check does not connect: early-return 'degraded').
    let bridgeUp = false;
    for (let i = 0; i < 50 && !bridgeUp; i++) {
      try {
        await callTool('terminal-list');
        bridgeUp = true;
      } catch { /* WS aún no conectado */ }
      if (!bridgeUp) await sleep(300);
    }
    step('Bridge WS MCA↔backend operativo (terminal-list OK)', bridgeUp);
    if (!bridgeUp) throw new Error('el MCA no conectó al bridge WS');

    const health = await callTool('-health-check');
    step('health-check ready', health?.status === 'ready', `status=${health?.status}`);

    // Authenticated "UI" client (the user's terminal window)
    uiClient = await server.createClient();
    await uiClient.authenticate(OWNER_EMAIL);

    // =======================================================================
    // 1. The agent (MCA bridge) does not get a shell on the host
    // =======================================================================

    let agentErr: unknown;
    try {
      await callTool('terminal-create');
    } catch (e) {
      agentErr = e;
    }
    // The MCA re-wraps the code (INTERNAL_ERROR); the message is the gate's.
    step('agente: terminal-create sobre admin.bash rechazado', /FORBIDDEN|Admin privileges required/.test(String(agentErr)), String(agentErr).slice(0, 120));

    // =======================================================================
    // 2. System admin UI flow: real host PTY
    // =======================================================================

    const terminalId = `term_smoke_${Date.now().toString(36)}`;
    const created = await wsAction(uiClient, 'terminal.create', { terminalId, appId: TERMINAL_APP_ID, mcaId: 'mca.teros.admin.bash' });
    step('UI terminal.create (host)', created?.host === true, `id=${terminalId} host=${created?.host}`);

    const agentList = await callTool('terminal-list');
    step('agente: terminal-list no muestra el host PTY',
      !(agentList.sessions ?? []).some((s: any) => s.terminalId === terminalId));

    let readErr: unknown;
    try {
      await callTool('terminal-read', { terminalId });
    } catch (e) {
      readErr = e;
    }
    step('agente: terminal-read del host PTY rechazado', /FORBIDDEN_TERMINAL|No access to terminal/i.test(String(readErr)));

    await wsAction(uiClient, 'terminal.write', { terminalId, data: 'echo SMOKE_$((40+2))', sendEnter: true });
    const out1 = await readUntil(uiClient, terminalId, /SMOKE_42/);
    step('write + read: echo ejecutado', out1.includes('SMOKE_42'));

    await wsAction(uiClient, 'terminal.write', { terminalId, data: 'echo "ENV_${SMOKE_BACKEND_SECRET:-scrubbed}"', sendEnter: true });
    const envOut = await readUntil(uiClient, terminalId, /^ENV_/m);
    step('host PTY sin secretos del backend en el env', /^ENV_scrubbed\s*$/m.test(envOut));

    await wsAction(uiClient, 'terminal.write', { terminalId, data: 'python3', sendEnter: true });
    const wait = await wsAction(uiClient, 'terminal.waitFor', { terminalId, pattern: '>>>', timeoutMs: 10_000 });
    step('waitFor: REPL de python (>>>)', wait?.matched === true, `line=${JSON.stringify(String(wait?.line ?? '').slice(-60))}`);

    await wsAction(uiClient, 'terminal.write', { terminalId, data: "print('REPL_OK')", sendEnter: true });
    await readUntil(uiClient, terminalId, /REPL_OK/);
    await wsAction(uiClient, 'terminal.input', { terminalId, data: '\x04' });
    // REPL exit verified semantically: if ctrl-d gave control back
    // to bash, `echo $((6*7))` produces its own '42' line; if we were still in
    // python it would raise SyntaxError and would never show up. The prompt is not
    // matched because it varies per machine (here it is '[user@host:cwd] ⚡', not '$ ').
    await wsAction(uiClient, 'terminal.write', { terminalId, data: 'echo $((6*7))', sendEnter: true });
    const backOut = await readUntil(uiClient, terminalId, /^42$/m);
    step('ctrl-d: salida del REPL (bash evalúa de nuevo)', /^42$/m.test(backOut));

    const outputPromise = uiClient.waitFor(
      (msg: any) =>
        msg.type === 'terminal_output' &&
        msg.terminalId === terminalId &&
        String(msg.data ?? '').includes('UI_SEES_THIS'),
      10_000,
    );
    await wsAction(uiClient, 'terminal.input', { terminalId, data: 'echo UI_SEES_THIS\r' });
    const live = await outputPromise;
    step('UI recibe terminal_output en vivo', String(live.data).includes('UI_SEES_THIS'));

    // terminal.destroy unsubscribes its caller before the PTY's
    // terminal_exit arrives: it verifies that the session disappears.
    await wsAction(uiClient, 'terminal.destroy', { terminalId });
    const afterDestroy = await wsAction(uiClient, 'terminal.list', {});
    step('UI destruye → la sesión desaparece',
      !(afterDestroy.sessions ?? []).some((s: any) => s.terminalId === terminalId));

    // =======================================================================
    // Resultado
    // =======================================================================

    console.log(`\n=== Resultado: ${passed} OK, ${failed} FALLOS ===`);
    // Explicit exit: the event loop stays alive (TestServer's mongoClient,
    // internal handles) and the process would hang until the shell timeout.
    process.exit(failed > 0 ? 1 : 0);
  } catch (error) {
    console.error(`\n💥 Error fatal: ${error instanceof Error ? error.stack : error}`);
    process.exitCode = 1;
  } finally {
    mcaProcess?.kill();
    uiClient?.close();
    await server?.close();
  }
}

main();
