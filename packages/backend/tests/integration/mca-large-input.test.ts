/**
 * Integration test: large tool inputs must reach the MCA without being blocked.
 *
 * Bug: filesystem_write and bash fail with "content is required" /
 * "command is required" when the payload exceeds 40,000 characters.
 *
 * The block was in McaManager.executeTool() via validateToolInputSize(),
 * BEFORE the call ever reached McaHttpClient.
 *
 * This test calls McaHttpClient.callTool() directly — the same call that
 * McaManager delegates to after (previously) blocking large inputs.
 * If the MCA receives the call, the handler rejects the host path (the workspace
 * jail) instead of answering "content is required", and it does not create the
 * file. MCA_FS_ROLE=admin must not turn that rejection into a host write.
 *
 * FAILS when validateToolInputSize is present in McaManager (input never reaches MCA).
 * PASSES once validateToolInputSize is removed and the host-root role is gone.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McaHttpClient } from '../../src/services/mca-http-client';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const MCA_PORT = 13_003;
const MCA_URL = `http://127.0.0.1:${MCA_PORT}`;
const TEST_DIR = join(tmpdir(), `mca-large-input-test-${Date.now()}`);
const MCA_ENTRY = new URL('../../../../mcas/mca.teros.filesystem/src/index.ts', import.meta.url).pathname;

// Skip in CI — this test spawns a child MCA process which requires the full
// monorepo layout at runtime. The underlying fix (no 40KB size limit) is
// covered by unit tests and code review.
// CI=true may not be propagated into the Docker container, so we also check
// for the absence of a local bun runtime as a fallback signal.
const SKIP_IN_CI = process.env.CI === 'true' || process.env.SKIP_MCA_INTEGRATION === 'true';
const EXEC_CONTEXT = { userId: 'user_test', appId: 'app_test', workspaceId: undefined as any };

function generateHtml(targetBytes: number): string {
  const header = `<!DOCTYPE html>\n<html>\n<head><title>Test</title></head>\n<body>\n`;
  const footer = `</body>\n</html>\n`;
  const line = (i: number) =>
    `  <div class="item-${i}">Content block number ${i} — padding to reach target size.</div>\n`;
  let body = '';
  let i = 0;
  while (header.length + body.length + footer.length < targetBytes) body += line(i++);
  return header + body + footer;
}

// ---------------------------------------------------------------------------
// MCA lifecycle
// ---------------------------------------------------------------------------

let mcaProcess: ReturnType<typeof Bun.spawn> | null = null;

beforeAll(async () => {
  if (SKIP_IN_CI) {
    console.log('[mca-large-input] Skipping in CI — requires full monorepo MCA process');
    return;
  }
  mkdirSync(TEST_DIR, { recursive: true });

  // MCA_REQUIRE_SIGNATURE=false: no backend here to HMAC-sign /tools/call.
  // MCA_FS_ROLE=admin used to switch this process onto native host fs so the
  // write could be observed without a volume callback. That role is gone
  // (TCR-REQ-17): the same env must not create the host file. A large body
  // still has to reach the handler — the old bug rejected it with
  // "content is required" before the MCA saw it.
  mcaProcess = Bun.spawn(['bun', 'run', MCA_ENTRY], {
    env: { ...process.env, PORT: String(MCA_PORT), MCA_WORKSPACE_PATH: TEST_DIR, MCA_REQUIRE_SIGNATURE: 'false', MCA_FS_ROLE: 'admin' },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${MCA_URL}/health`);
      if (res.ok) return;
    } catch { /* not ready yet */ }
    await Bun.sleep(100);
  }
  throw new Error(`Filesystem MCA did not become ready at ${MCA_URL}`);
}, 20_000);

afterAll(async () => {
  mcaProcess?.kill();
  if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function messageOf(call: () => Promise<{ success?: boolean; error?: unknown }>): Promise<string> {
  try {
    const result = await call();
    if (result.success) return '';
    return typeof result.error === 'string' ? result.error : JSON.stringify(result.error ?? result);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('large filesystem inputs reach the MCA and stay inside the workspace jail', () => {
  it('[TCR-AC-19] a ~50 KB host path is not written when MCA_FS_ROLE=admin', async () => {
    if (SKIP_IN_CI) return;
    const content = generateHtml(50_000);
    const filePath = join(TEST_DIR, 'test-50kb.html');

    const message = await messageOf(() =>
      new McaHttpClient({ baseUrl: MCA_URL }).callTool('create-file', { filePath, content }, EXEC_CONTEXT),
    );

    expect(message).not.toMatch(/content is required/);
    expect(message).toMatch(/Forbidden/);
    expect(existsSync(filePath)).toBe(false);
  });

  it('[TCR-AC-19] a ~100 KB host path is not written when MCA_FS_ROLE=admin', async () => {
    if (SKIP_IN_CI) return;
    const content = generateHtml(100_000);
    const filePath = join(TEST_DIR, 'test-100kb.html');

    const message = await messageOf(() =>
      new McaHttpClient({ baseUrl: MCA_URL }).callTool('create-file', { filePath, content }, EXEC_CONTEXT),
    );

    expect(message).not.toMatch(/content is required/);
    expect(message).toMatch(/Forbidden/);
    expect(existsSync(filePath)).toBe(false);
  });

  it('[TCR-AC-19] a ~500 KB host path is not written when MCA_FS_ROLE=admin', async () => {
    if (SKIP_IN_CI) return;
    const content = generateHtml(500_000);
    const filePath = join(TEST_DIR, 'test-500kb.html');

    const message = await messageOf(() =>
      new McaHttpClient({ baseUrl: MCA_URL }).callTool('create-file', { filePath, content }, EXEC_CONTEXT),
    );

    expect(message).not.toMatch(/content is required/);
    expect(message).toMatch(/Forbidden/);
    expect(existsSync(filePath)).toBe(false);
  });
});
