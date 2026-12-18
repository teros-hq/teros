/**
 * Workspace persistence helpers for mca.teros.browser.
 *
 * Objects-first (WS1c) persists media via ctx.objects.put → backend object
 * store (/data/agent-apps-objects/<appId>/obj_*), which is permanent and
 * publicly retrievable via GET /objects/:objectId — but it is NOT the
 * workspace volume agents (and humans) browse.
 *
 * Incident fb_caf71ae2958c312a / fb_308df10c8279a762 (2026-10-31): the WS1c
 * code only activated on the first MCA respawn (the 12:57 backend restart)
 * and screenshots/videos "vanished" — they were in the object store, nothing
 * landed on /workspace, and a HEAD probe of the object URL 404'd (the public
 * route only handled GET), so the files looked destroyed.
 *
 * Rule after the incident: media tools must land the file on /workspace
 * (visible, immediate) AND persist the object (permanent URL). These helpers
 * implement the workspace half; the object half stays in the tool handlers
 * (ctx.objects.put).
 */

import { requireWorkspacePath } from "@teros/mca-sdk"
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"

/**
 * Root of the workspace volume for this process. Read per call (not at
 * import time) so tests can point it at a tmpdir via MCA_WORKSPACE_PATH.
 *
 * @spec WPATH-REQ-1
 */
export function workspaceRoot(): string {
  return requireWorkspacePath()
}

export interface WorkspaceWriteResult {
  ok: boolean
  path: string
  error?: string
}

export const HIDDEN_APP_DATA_DIR = ".apps"

function isStrictlyInside(parent: string, path: string): boolean {
  return path.startsWith(parent + sep)
}

function refuseOutsideOrHidden(root: string, target: string, requested: string): void {
  if (!isStrictlyInside(root, target)) {
    throw new Error(`The path leaves the workspace: ${requested}`)
  }
  const hidden = join(root, HIDDEN_APP_DATA_DIR)
  if (target === hidden || isStrictlyInside(hidden, target)) {
    throw new Error(`${HIDDEN_APP_DATA_DIR}/ holds other apps' data and is not writable: ${requested}`)
  }
}

export function resolveWorkspacePath(
  requested: string | undefined,
  defaultDir: string,
  defaultName: string,
): string {
  const root = resolve(workspaceRoot())
  const name = requested?.trim() || join(defaultDir, defaultName)
  if (isAbsolute(name)) {
    throw new Error(`Use a path relative to the workspace (e.g. "shots/page.png"), not an absolute path: ${name}`)
  }
  const target = resolve(root, name)
  refuseOutsideOrHidden(root, target, name)
  return target
}

async function assertRealPathInside(dir: string, requested: string): Promise<void> {
  const realRoot = await realpath(resolve(workspaceRoot()))
  let existing = dir
  while (!(await lstat(existing).catch(() => null)) && dirname(existing) !== existing) {
    existing = dirname(existing)
  }
  const realDir = await realpath(existing)
  if (realDir !== realRoot) refuseOutsideOrHidden(realRoot, realDir, requested)
}

async function makeDirInside(dir: string, requested: string): Promise<void> {
  await assertRealPathInside(dir, requested)
  await mkdir(dir, { recursive: true })
  await assertRealPathInside(dir, requested)
}

export async function ensureWorkspaceDir(requested: string | undefined, defaultDir: string): Promise<string> {
  const root = resolve(workspaceRoot())
  const name = requested?.trim() || defaultDir
  if (isAbsolute(name)) {
    throw new Error(`Use a path relative to the workspace (e.g. "videos"), not an absolute path: ${name}`)
  }
  const target = resolve(root, name)
  refuseOutsideOrHidden(root, target, name)
  await makeDirInside(target, name)
  return target
}

/**
 * Write a buffer into the workspace volume. Best-effort by design: the
 * object store remains the source of truth, so a workspace failure must not
 * fail the tool — the result reports what happened and the caller surfaces
 * it in its output.
 */
export async function writeToWorkspace(
  data: Buffer | string,
  targetPath: string,
): Promise<WorkspaceWriteResult> {
  try {
    await makeDirInside(dirname(targetPath), targetPath)
    const existing = await lstat(targetPath).catch(() => null)
    if (existing?.isSymbolicLink()) {
      throw new Error(`Refusing to write through a symbolic link: ${targetPath}`)
    }
    await writeFile(targetPath, data)
    return { ok: true, path: targetPath }
  } catch (error) {
    // no-empty-catch: the failure is surfaced to the caller (ok:false +
    // error) and from there into the tool output — a silent swallow here is
    // exactly what made fb_caf71ae2958c312a look like a success with no
    // file. We never throw: objects persistence wins over workspace copy.
    return {
      ok: false,
      path: targetPath,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function saveToWorkspace(
  data: Buffer | string,
  requested: string | undefined,
  defaultDir: string,
  defaultName: string,
): Promise<WorkspaceWriteResult> {
  let targetPath: string
  try {
    targetPath = resolveWorkspacePath(requested, defaultDir, defaultName)
  } catch (error) {
    return {
      ok: false,
      path: "",
      error: error instanceof Error ? error.message : String(error),
    }
  }
  return writeToWorkspace(data, targetPath)
}
