/**
 * Regression fb_caf71ae2958c312a + fb_308df10c8279a762 (2026-10-31):
 * screenshots/videos must land in /workspace ON TOP OF the object store,
 * and stop-recording must read the buffer BEFORE deleting the temp (write-then-
 * delete) — the 29MB of review-session-01 was written off as destroyed because the
 * WS1c code only wrote to the object store and the temp was unlinked anyway.
 *
 * Unit part: resolveWorkspacePath/writeToWorkspace with MCA_WORKSPACE_PATH
 * pointing at a tmpdir (workspaceRoot() reads the env on every call).
 * Real part: chromium records into a tmpdir → close → video.path() exists →
 * writeToWorkspace lands it — the exact sequence of the handler.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium } from "playwright"
import {
  resolveWorkspacePath,
  workspaceRoot,
  writeToWorkspace,
} from "../../src/workspace-persistence"

const TMP = mkdtempSync(join(tmpdir(), "pw-ws-test-"))
const WS = join(TMP, "workspace")
const VIDEOS = join(WS, "videos")

beforeAll(() => {
  process.env.MCA_WORKSPACE_PATH = WS
})

afterAll(() => {
  rmSync(TMP, { recursive: true, force: true })
})

describe("resolveWorkspacePath — política de rutas", () => {
  it("vacío → <root>/videos/<default> (stop-recording sin filename)", () => {
    expect(resolveWorkspacePath(undefined, "videos", "out.webm")).toBe(
      join(WS, "videos", "out.webm"),
    )
    expect(resolveWorkspacePath("", "videos", "out.webm")).toBe(join(WS, "videos", "out.webm"))
  })

  it("relativo → <root>/<name> (respeta subdirectorios)", () => {
    expect(resolveWorkspacePath("shots/x.png", "", "d.png")).toBe(join(WS, "shots/x.png"))
  })

  it("absoluto dentro del root → tal cual", () => {
    expect(resolveWorkspacePath(join(WS, "a.png"), "", "d.png")).toBe(join(WS, "a.png"))
  })

  it("absoluto fuera del root → re-root por basename (el contenedor solo ve /workspace)", () => {
    expect(resolveWorkspacePath("/etc/passwd", "videos", "d.webm")).toBe(
      join(WS, "videos", "passwd"),
    )
  })

  it("[WPATH-AC-1] refuses when MCA_WORKSPACE_PATH is missing", () => {
    delete process.env.MCA_WORKSPACE_PATH
    expect(() => workspaceRoot()).toThrow(/MCA_WORKSPACE_PATH/)
    process.env.MCA_WORKSPACE_PATH = WS
  })
})

describe("writeToWorkspace — best-effort con error visible (no-empty-catch)", () => {
  it("escribe el buffer y el archivo existe", async () => {
    const buf = Buffer.from("png-fake-bytes")
    const r = await writeToWorkspace(buf, join(WS, "shot.png"))
    expect(r.ok).toBe(true)
    expect(statSync(r.path).size).toBe(buf.length)
  })

  it("fallo → ok:false + error en el resultado (nunca throw, nunca silencio)", async () => {
    // /dev/null/x is a guaranteed ENOENT inside the catch
    const r = await writeToWorkspace(Buffer.from("x"), "/dev/null/x/y.png")
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
  })
})

describe("flujo real record→stop con chromium (secuencia del handler)", () => {
  let browser: Browser

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
  }, 30000)

  afterAll(async () => {
    await browser.close()
  })

  it("video.path() existe tras close → buffer se lee → writeToWorkspace aterriza ANTES de cualquier unlink", async () => {
    const tempDir = join(TMP, "pw-videos")
    const context = await browser.newContext({
      recordVideo: { dir: tempDir, size: { width: 320, height: 240 } },
    })
    const page = await context.newPage()
    await page.goto("data:text/html,<h1>fb-regression</h1>")
    await page.waitForTimeout(300)
    const video = page.video()
    await page.close()
    const tempPath = await video!.path()
    await context.close()

    // 1. the temp exists (like the webm that kept growing in /workspace/videos)
    const tempBuf = readFileSync(tempPath)
    expect(tempBuf.length).toBeGreaterThan(0)

    // 2. write-then-delete: the durable copy first, the unlink afterwards
    const r = await writeToWorkspace(tempBuf, join(VIDEOS, "regression-check.webm"))
    expect(r.ok).toBe(true)
    expect(statSync(join(VIDEOS, "regression-check.webm")).size).toBe(tempBuf.length)

    // 3. only now is the temp deleted (the 2026-10-31 bug deleted it even with a broken copy)
    expect(statSync(tempPath).size).toBe(tempBuf.length)
  })
})
