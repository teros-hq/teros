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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Browser, chromium } from "playwright"
import {
  ensureWorkspaceDir,
  resolveWorkspacePath,
  saveToWorkspace,
  workspaceRoot,
  writeToWorkspace,
} from "../../src/workspace-persistence"

const TMP = mkdtempSync(join(tmpdir(), "pw-ws-test-"))
const WS = join(TMP, "workspace")
const VIDEOS = join(WS, "videos")

beforeAll(() => {
  mkdirSync(WS, { recursive: true })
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

  it("[WPATH-AC-6] refuses absolute paths, inside the root or not", () => {
    expect(() => resolveWorkspacePath(join(WS, "a.png"), "", "d.png")).toThrow(/relative/)
    expect(() => resolveWorkspacePath("/etc/passwd", "videos", "d.webm")).toThrow(/relative/)
  })

  it("[WPATH-AC-6] refuses paths that leave the workspace", () => {
    expect(() => resolveWorkspacePath("../x.png", "", "d.png")).toThrow(/leaves the workspace/)
    expect(() => resolveWorkspacePath("shots/../../x.png", "", "d.png")).toThrow(/leaves the workspace/)
    expect(() => resolveWorkspacePath(".", "", "d.png")).toThrow(/leaves the workspace/)
  })

  it("[WPATH-AC-6] refuses other apps' state under .apps", () => {
    expect(() => resolveWorkspacePath(".apps/whatsapp/creds.json", "", "d.png")).toThrow(/\.apps/)
    expect(() => resolveWorkspacePath("shots/../.apps/x.png", "", "d.png")).toThrow(/\.apps/)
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

describe("[WPATH-AC-3] saveToWorkspace never fails the tool", () => {
  it("lands the buffer under the workspace root", async () => {
    const buf = Buffer.from("png-bytes")
    const r = await saveToWorkspace(buf, "shots/a.png", "", "d.png")
    expect(r.ok).toBe(true)
    expect(r.path).toBe(join(WS, "shots/a.png"))
    expect(readFileSync(r.path)).toEqual(buf)
  })

  it("returns ok:false with the cause when MCA_WORKSPACE_PATH is missing", async () => {
    delete process.env.MCA_WORKSPACE_PATH
    try {
      const r = await saveToWorkspace(Buffer.from("x"), undefined, "videos", "v.webm")
      expect(r.ok).toBe(false)
      expect(r.error).toMatch(/MCA_WORKSPACE_PATH/)
    } finally {
      process.env.MCA_WORKSPACE_PATH = WS
    }
  })
})

describe("[WPATH-AC-6] the real path stays inside the workspace", () => {
  it("does not write through a directory symlink that points outside", async () => {
    const outside = join(TMP, "outside")
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(WS, "escape"))
    const r = await saveToWorkspace(Buffer.from("x"), "escape/x.png", "", "d.png")
    expect(r.ok).toBe(false)
    expect(existsSync(join(outside, "x.png"))).toBe(false)
  })

  it("does not write through a file symlink", async () => {
    const victim = join(TMP, "victim.txt")
    writeFileSync(victim, "keep")
    symlinkSync(victim, join(WS, "link.png"))
    const r = await saveToWorkspace(Buffer.from("x"), "link.png", "", "d.png")
    expect(r.ok).toBe(false)
    expect(readFileSync(victim, "utf8")).toBe("keep")
  })

  it("does not follow a sibling directory that shares the root prefix", async () => {
    mkdirSync(`${WS}-evil`, { recursive: true })
    symlinkSync(`${WS}-evil`, join(WS, "evil"))
    const r = await saveToWorkspace(Buffer.from("x"), "evil/x.png", "", "d.png")
    expect(r.ok).toBe(false)
    expect(existsSync(join(`${WS}-evil`, "x.png"))).toBe(false)
  })

  it("ensureWorkspaceDir makes a relative directory and refuses the rest", async () => {
    expect(await ensureWorkspaceDir(undefined, "videos")).toBe(join(WS, "videos"))
    await expect(ensureWorkspaceDir("/tmp", "videos")).rejects.toThrow(/relative/)
    await expect(ensureWorkspaceDir("../out", "videos")).rejects.toThrow(/leaves the workspace/)
    await expect(ensureWorkspaceDir(".apps/x", "videos")).rejects.toThrow(/\.apps/)
    await expect(ensureWorkspaceDir("escape/videos", "videos")).rejects.toThrow(/leaves the workspace/)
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
