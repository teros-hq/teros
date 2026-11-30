/**
 * Saved layouts that still hold a Board, Project or Projects window open
 * Tasks windows on the equivalent scope and view, and those three window
 * types are offered nowhere (TASKW-REQ-12). Real registry and tiling store;
 * nothing is rendered.
 *
 *   cd packages/app && npx vitest run src/windows/TodoWindow/scope/legacyWindows
 */
import { describe, expect, it } from "vitest"
import { windowRegistry } from "../../../services/windowRegistry"
import { useTilingStore } from "../../../store/tilingStore"
import { launcherTypes } from "../../LauncherWindow/launcherModel"
import { registerAllWindowTypes } from "../../index"
import { LEGACY_TASK_WINDOWS, legacyTasksWindow } from "./legacyWindows"

registerAllWindowTypes()

const saved = (id: string, type: string, props: Record<string, unknown>) => ({
  id,
  type,
  props,
  containerId: "c1",
  desktopIndex: 0,
  history: [{ type, props }],
  historyIndex: 0,
})

describe("saved board, project and projects windows", () => {
  it("[TASKW-AC-15] a saved layout with board (a project), project and projects windows opens Tasks windows on the project's Summary, the project's Summary and Projects", () => {
    const store = useTilingStore.getState()
    store.resetDesktops()
    store.restoreDesktops(useTilingStore.getState().desktops, 0, {
      w_board: saved("w_board", "board", { workspaceId: "ws1", projectId: "proj_1", projectName: "Website" }),
      w_project: saved("w_project", "project", { workspaceId: "ws1", projectId: "proj_2", projectName: "Podcast" }),
      w_projects: saved("w_projects", "projects", { workspaceId: "ws1" }),
    })
    const w = useTilingStore.getState().windows
    expect([w.w_board.type, w.w_project.type, w.w_projects.type]).toEqual(["todo", "todo", "todo"])
    expect(w.w_board.props).toEqual({ workspaceId: "ws1", appId: undefined, scopeId: "proj_1", view: "summary" })
    expect(w.w_project.props).toEqual({ workspaceId: "ws1", appId: undefined, scopeId: "proj_2", view: "summary" })
    expect(w.w_projects.props).toEqual({ workspaceId: "ws1", appId: undefined, scopeId: undefined, view: "projects" })
    // Their history too: Back never leads to a window type that is gone.
    expect(w.w_board.history.map((e) => e.type)).toEqual(["todo"])
  })

  it("[TASKW-AC-15] the board's project picker (no project) opens the workspace's Projects; other windows are untouched", () => {
    expect(legacyTasksWindow("board", { workspaceId: "ws1" })).toEqual({ type: "todo", props: { workspaceId: "ws1", view: "projects" } })
    expect(legacyTasksWindow("chat", { channelId: "c" })).toBeNull()
  })

  it("[TASKW-AC-15] the launcher offers none of the three types, and none is registered", () => {
    const offered = launcherTypes(windowRegistry.getAll(), { role: "admin", devtools: true }, () => true).map((d) => d.type)
    for (const type of LEGACY_TASK_WINDOWS) {
      expect(offered).not.toContain(type)
      expect(windowRegistry.has(type)).toBe(false)
    }
    expect(offered).toContain("todo")
  })
})
