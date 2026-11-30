/**
 * The Tasks window's scope and view, as data (TASKW-REQ-1..3): the window
 * always shows one scope — the workspace, a project node or a group
 * (section) node — through one of the views that scope offers. Pure, except
 * the per-device memory of the last view of each scope (localStorage).
 */
import { ancestors, type TreeIndex } from "../model/tree"
import type { TreeNode } from "../model/types"

/** @spec TASKW-REQ-1 */
export type ScopeKind = "workspace" | "project" | "group"

/** @spec TASKW-REQ-2 */
export type TasksView = "forYou" | "today" | "projects" | "tree" | "summary" | "board"

/**
 * The views each scope offers, in switcher order; the first one is where a
 * scope opens the first time (TASKW-REQ-3). There is no Board of the workspace.
 * @spec TASKW-REQ-2
 */
export const SCOPE_VIEWS: Record<ScopeKind, readonly TasksView[]> = {
  workspace: ["forYou", "today", "projects", "tree"],
  project: ["summary", "board", "tree"],
  group: ["board", "tree"],
}

/** Where a Tasks window stands: its scope (null = the workspace) and its view. @spec TASKW-REQ-1 */
export interface TasksPlace {
  scopeId: string | null
  view: TasksView
}

/**
 * The kind of a scope: the workspace for null, the node's kind for a project
 * or a group; null when the node is not in the tree or is a task.
 * @spec TASKW-REQ-1
 */
export function scopeKind(index: TreeIndex, scopeId: string | null): ScopeKind | null {
  if (scopeId === null) return "workspace"
  const n = index.byId.get(scopeId)
  if (!n || n.kind === "task") return null
  return n.kind
}

/**
 * The scope a node id stands for: the node itself when it is a project or a
 * group, else its nearest project or group ancestor, else the workspace. Saved
 * windows of the former tree focus may name a task.
 * @spec TASKW-REQ-12
 */
export function scopeOf(index: TreeIndex, id: string): string | null {
  const n = index.byId.get(id)
  if (!n) return id
  if (n.kind !== "task") return id
  const up = ancestors(index, id).filter((a) => a.kind !== "task")
  return up.length ? up[up.length - 1].nodeId : null
}

/**
 * The breadcrumb's nodes after the workspace: from the outermost container
 * down to the scope ([] for the workspace).
 * @spec TASKW-REQ-1
 */
export function scopeCrumbs(index: TreeIndex, scopeId: string | null): TreeNode[] {
  if (scopeId === null) return []
  const n = index.byId.get(scopeId)
  if (!n) return []
  return [...ancestors(index, scopeId), n]
}

const VIEW_KEY = "teros-tasks-view"

/** The view last used for a project or section on this device, if any. @spec TASKW-REQ-3 */
export function rememberedView(scopeId: string): TasksView | null {
  try {
    const v = globalThis.localStorage?.getItem(`${VIEW_KEY}:${scopeId}`)
    return v ? (v as TasksView) : null
  } catch {
    return null
  }
}

/** @spec TASKW-REQ-3 */
export function rememberView(scopeId: string, view: TasksView): void {
  try {
    globalThis.localStorage?.setItem(`${VIEW_KEY}:${scopeId}`, view)
  } catch {}
}

/**
 * The view a scope opens on: the workspace on For you; a project or a section
 * on the view last used for it on this device, or on its first view.
 * @spec TASKW-REQ-3
 */
export function openingView(kind: ScopeKind, scopeId: string | null): TasksView {
  if (kind === "workspace" || scopeId === null) return SCOPE_VIEWS.workspace[0]
  const last = rememberedView(scopeId)
  return last && SCOPE_VIEWS[kind].includes(last) ? last : SCOPE_VIEWS[kind][0]
}

/** The view to show: the asked one when the scope offers it, else the scope's opening view. @spec TASKW-REQ-2 */
export function resolveView(kind: ScopeKind, scopeId: string | null, asked: TasksView | undefined): TasksView {
  return asked && SCOPE_VIEWS[kind].includes(asked) ? asked : openingView(kind, scopeId)
}

/**
 * The window's own history of places: moving pushes where it stood, Back pops.
 * @spec TASKW-REQ-3
 */
export interface TasksHistory {
  place: { scopeId: string | null; view?: TasksView }
  back: Array<{ scopeId: string | null; view?: TasksView }>
}

/** @spec TASKW-REQ-3 */
export function goTo(h: TasksHistory, scopeId: string | null, view?: TasksView): TasksHistory {
  if (h.place.scopeId === scopeId && (view === undefined || h.place.view === view)) return h
  return { place: { scopeId, view }, back: [...h.back, h.place] }
}

/** @spec TASKW-REQ-3 */
export function goBack(h: TasksHistory): TasksHistory {
  if (h.back.length === 0) return h
  return { place: h.back[h.back.length - 1], back: h.back.slice(0, -1) }
}
