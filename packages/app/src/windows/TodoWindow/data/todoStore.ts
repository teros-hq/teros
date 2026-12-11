/**
 * Shared To Do data for every window of an app (the tree window and every
 * todo-node detail window read the same cache):
 *   - the whole tree (get-tree, flattened + indexed);
 *   - node details (get-node) and days (get-day) that some mounted window
 *     WATCHES — a refresh reloads exactly those;
 *   - the workspace's projects (list-projects), for the surfaces that list
 *     without the whole tree: the Tasks window's Projects view, the navbar
 *     and Home (TASKW-REQ-6, UTTV-REQ-4);
 *   - the recent activity and daily statistics of projects some mounted
 *     Mission view WATCHES (get-project-activity, UTTV-REQ-10);
 *   - cross-window UI signals: the node last opened in a detail window (the
 *     tree highlights it) and focus-mode requests from the detail's eye.
 *
 * Realtime: one `todo:<user>` subscription for the session; every
 * `todo_node_changed` (the session delivery of `todo.node_changed`) schedules a debounced refresh
 * of each subscribed app. A visible-tab poll is the safety net.
 */
import { create } from "zustand"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { buildIndex, type TreeIndex } from "../model/tree"
import type { DayData, NodeDetail, NodeState, ProjectRef, TreeNode } from "../model/types"
import { callTodo } from "./todoApi"

type Status = "loading" | "ready" | "error" | "missing"

/**
 * A project as list-projects returns it: its name, description and context,
 * where it sits, and how many tasks it holds per state (archived ones left out).
 * @spec TASKW-REQ-6
 */
export interface ProjectSummary {
  nodeId: string
  parentId: string | null
  name: string
  description: string
  context: string
  /** The project this one is inside of, if any. */
  project: ProjectRef | null
  archived: boolean
  archivedAt: number | null
  counts: Record<NodeState, number>
  total: number
  createdAt: number
  updatedAt: number
}

/**
 * An event recorded for a task of a project (board_events), as
 * get-project-activity returns it. `details` is absent on events that carry
 * none; board-era moves name columns (fromColumn/toColumn), tree-era ones
 * states (fromStatus/toStatus).
 * @spec UTTV-REQ-10
 */
export interface ProjectEvent {
  eventId: string
  projectId: string | null
  taskId: string | null
  taskTitle: string | null
  eventType: string
  /** agentId, userId or 'system' (or 'system:…'). */
  actor: string
  /** ISO 8601. */
  timestamp: string
  details?: Record<string, unknown>
}

/** The statistics of one UTC day of a project and the projects nested in it. @spec UTTV-REQ-10 */
export interface ProjectDay {
  date: string
  tasksCreated: number
  tasksMoved: number
  tasksCompleted: number
  tasksBlocked: number
  tasksArchived: number
  tasksStarted: number
  progressNotesPosted: number
  dependenciesAdded: number
  dependenciesRemoved: number
  assignmentsMade: number
  unassignmentsMade: number
}

/** get-project-activity. @spec UTTV-REQ-10 */
export interface ProjectActivity {
  project: ProjectRef
  /** Newest first. */
  events: ProjectEvent[]
  /** The last days, oldest first, today last. */
  daily: ProjectDay[]
}

export interface AppSlice {
  /** Every project of the workspace, archived ones included, in tree order. */
  projects: ProjectSummary[]
  projectsStatus: Status
  nodes: TreeNode[]
  index: TreeIndex
  treeStatus: Status
  treeError: string | null
  details: Record<string, NodeDetail>
  detailStatus: Record<string, Status>
  days: Record<string, DayData>
  /** Activity of the projects a Mission view watches, by project node id. */
  activity: Record<string, ProjectActivity>
  activityStatus: Record<string, Status>
  /** Node shown by the most recently focused detail window. */
  lastOpened: string | null
  /** Focus-mode request from a detail window (`n` bumps on every request). */
  focusRequest: { id: string | null; n: number }
  /** A node created from the tree whose detail should open with the title in edit mode. */
  editTitleFor: string | null
  /** The tree clicked a node that is already open: its detail windows pulse (`n` bumps on every click). */
  ping: { id: string | null; n: number }
}

const emptySlice = (): AppSlice => ({
  projects: [],
  projectsStatus: "loading",
  nodes: [],
  index: buildIndex([]),
  treeStatus: "loading",
  treeError: null,
  details: {},
  detailStatus: {},
  days: {},
  activity: {},
  activityStatus: {},
  lastOpened: null,
  focusRequest: { id: null, n: 0 },
  editTitleFor: null,
  ping: { id: null, n: 0 },
})

interface TodoStore {
  apps: Record<string, AppSlice>
  patch: (appId: string, fn: (s: AppSlice) => Partial<AppSlice>) => void
}

export const useTodoStore = create<TodoStore>()((set) => ({
  apps: {},
  patch: (appId, fn) =>
    set((state) => {
      const cur = state.apps[appId] ?? emptySlice()
      return { apps: { ...state.apps, [appId]: { ...cur, ...fn(cur) } } }
    }),
}))

const EMPTY = emptySlice()
export function useAppSlice<T>(appId: string | null | undefined, pick: (s: AppSlice) => T): T {
  return useTodoStore((st) => pick((appId && st.apps[appId]) || EMPTY))
}
export const getSlice = (appId: string): AppSlice => useTodoStore.getState().apps[appId] ?? EMPTY

// ─── Loading ────────────────────────────────────────────────────────────────

function flatten(tree: Array<TreeNode & { children?: TreeNode[] }>): TreeNode[] {
  const out: TreeNode[] = []
  const walk = (list: Array<TreeNode & { children?: TreeNode[] }>) => {
    for (const n of list) {
      const { children, ...rest } = n
      out.push(rest as TreeNode)
      if (children) walk(children as Array<TreeNode & { children?: TreeNode[] }>)
    }
  }
  walk(tree)
  return out
}

const treeSig = new Map<string, string>()

export async function loadTree(appId: string): Promise<void> {
  try {
    // includeArchived always: the store holds everything and the tree filters
    // client-side (settings toggles stay instant, focus views complete).
    const res = await callTodo<{ tree: Array<TreeNode & { children?: TreeNode[] }> }>(appId, "get-tree", { depth: -1, includeArchived: true })
    const nodes = flatten(res.tree ?? [])
    const sig = JSON.stringify(nodes)
    if (treeSig.get(appId) === sig && getSlice(appId).treeStatus === "ready") return
    treeSig.set(appId, sig)
    useTodoStore.getState().patch(appId, () => ({ nodes, index: buildIndex(nodes), treeStatus: "ready", treeError: null }))
  } catch (err) {
    useTodoStore.getState().patch(appId, (s) => ({
      treeStatus: s.treeStatus === "ready" ? "ready" : "error",
      treeError: err instanceof Error ? err.message : String(err),
    }))
  }
}

export async function loadNode(appId: string, nodeId: string): Promise<void> {
  try {
    const res = await callTodo<{ node: NodeDetail }>(appId, "get-node", { nodeId })
    useTodoStore.getState().patch(appId, (s) => ({
      details: { ...s.details, [nodeId]: res.node },
      detailStatus: { ...s.detailStatus, [nodeId]: "ready" },
    }))
  } catch (err) {
    const missing = (err as { code?: string }).code === "NOT_FOUND"
    useTodoStore.getState().patch(appId, (s) => ({
      detailStatus: { ...s.detailStatus, [nodeId]: missing ? "missing" : s.details[nodeId] ? "ready" : "error" },
    }))
  }
}

/** @spec TASKW-REQ-6 Load the workspace's projects (archived included; the views set them apart). */
export async function loadProjects(appId: string): Promise<void> {
  try {
    const res = await callTodo<{ projects: ProjectSummary[] }>(appId, "list-projects", { includeArchived: true })
    useTodoStore.getState().patch(appId, () => ({ projects: res.projects ?? [], projectsStatus: "ready" }))
  } catch {
    useTodoStore.getState().patch(appId, (s) => ({ projectsStatus: s.projectsStatus === "ready" ? "ready" : "error" }))
  }
}

/** @spec UTTV-REQ-10 Load the recent activity and daily statistics of a project. */
export async function loadActivity(appId: string, projectId: string): Promise<void> {
  try {
    const res = await callTodo<ProjectActivity>(appId, "get-project-activity", { projectId })
    useTodoStore.getState().patch(appId, (s) => ({
      activity: { ...s.activity, [projectId]: res },
      activityStatus: { ...s.activityStatus, [projectId]: "ready" },
    }))
  } catch (err) {
    const missing = (err as { code?: string }).code === "NOT_FOUND"
    useTodoStore.getState().patch(appId, (s) => ({
      activityStatus: { ...s.activityStatus, [projectId]: missing ? "missing" : s.activity[projectId] ? "ready" : "error" },
    }))
  }
}

/**
 * Load the project list again if its last load failed (and nothing loaded it
 * since); nothing otherwise. The navbar calls it when its projects section
 * is opened; a restored connection reloads it through the refresh.
 * @spec UTTV-REQ-9
 */
export function reloadProjectsIfFailed(appId: string): void {
  if (getSlice(appId).projectsStatus === "error") void loadProjects(appId)
}

export async function loadDay(appId: string, day: string, today: string): Promise<void> {
  try {
    const res = await callTodo<DayData>(appId, "get-day", { day, today })
    useTodoStore.getState().patch(appId, (s) => ({ days: { ...s.days, [day]: res } }))
  } catch {
    /* keep the last good day */
  }
}

// ─── Watching + refresh ─────────────────────────────────────────────────────

const watchedNodes = new Map<string, Map<string, number>>()
const watchedActivity = new Map<string, Map<string, number>>()
const watchedDays = new Map<string, Map<string, { n: number; today: string }>>()

export function watchNode(appId: string, nodeId: string): () => void {
  const m = watchedNodes.get(appId) ?? new Map<string, number>()
  watchedNodes.set(appId, m)
  m.set(nodeId, (m.get(nodeId) ?? 0) + 1)
  void loadNode(appId, nodeId)
  return () => {
    const c = (m.get(nodeId) ?? 1) - 1
    if (c <= 0) m.delete(nodeId)
    else m.set(nodeId, c)
  }
}

/**
 * Keep a project's activity loaded while some Mission view shows it
 * (refcounted); every refresh of the app reloads it.
 * @spec UTTV-REQ-10
 */
export function watchActivity(appId: string, projectId: string): () => void {
  wire()
  const m = watchedActivity.get(appId) ?? new Map<string, number>()
  watchedActivity.set(appId, m)
  m.set(projectId, (m.get(projectId) ?? 0) + 1)
  void loadActivity(appId, projectId)
  return () => {
    const c = (m.get(projectId) ?? 1) - 1
    if (c <= 0) m.delete(projectId)
    else m.set(projectId, c)
  }
}

export function watchDay(appId: string, day: string, today: string): () => void {
  const m = watchedDays.get(appId) ?? new Map<string, { n: number; today: string }>()
  watchedDays.set(appId, m)
  const cur = m.get(day)
  m.set(day, { n: (cur?.n ?? 0) + 1, today })
  void loadDay(appId, day, today)
  return () => {
    const c = m.get(day)
    if (!c) return
    if (c.n <= 1) m.delete(day)
    else m.set(day, { ...c, n: c.n - 1 })
  }
}

const timers = new Map<string, ReturnType<typeof setTimeout>>()

/** Reload the tree plus every watched node and day of the app (debounced). */
export function scheduleRefresh(appId: string, delay = 120): void {
  const t = timers.get(appId)
  if (t) clearTimeout(t)
  timers.set(
    appId,
    setTimeout(() => {
      timers.delete(appId)
      if (subscribedApps.has(appId)) void loadTree(appId)
      if (projectApps.has(appId)) void loadProjects(appId)
      for (const id of watchedNodes.get(appId)?.keys() ?? []) void loadNode(appId, id)
      for (const [day, w] of watchedDays.get(appId) ?? []) void loadDay(appId, day, w.today)
      for (const id of watchedActivity.get(appId)?.keys() ?? []) void loadActivity(appId, id)
    }, delay),
  )
}

// ─── Realtime ───────────────────────────────────────────────────────────────

const subscribedApps = new Map<string, number>()
/** Apps whose project list some mounted surface shows (refcounted). */
const projectApps = new Map<string, number>()
const liveApps = (): Set<string> =>
  new Set([...subscribedApps.keys(), ...projectApps.keys(), ...[...watchedActivity].filter(([, m]) => m.size > 0).map(([appId]) => appId)])
let wired = false
let pollTimer: ReturnType<typeof setInterval> | null = null

function wire(): void {
  if (wired) return
  wired = true
  const client = getTerosClient()
  const subscribe = () => client.app.subscribeTodo().catch(() => {})
  subscribe()
  client.on("todo_node_changed", () => {
    for (const appId of liveApps()) scheduleRefresh(appId)
  })
  client.on("connected", () => {
    const apps = liveApps()
    if (apps.size === 0) return
    subscribe()
    for (const appId of apps) scheduleRefresh(appId, 0)
  })
  pollTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return
    for (const appId of subscribedApps.keys()) void loadTree(appId)
  }, 20000)
}

/** Keep the app's data live while mounted (refcounted). */
export function subscribeApp(appId: string): () => void {
  wire()
  const n = subscribedApps.get(appId) ?? 0
  subscribedApps.set(appId, n + 1)
  if (n === 0) void loadTree(appId)
  return () => {
    const c = (subscribedApps.get(appId) ?? 1) - 1
    if (c <= 0) subscribedApps.delete(appId)
    else subscribedApps.set(appId, c)
  }
}

/**
 * Keep the app's project list live while mounted (refcounted): loaded once,
 * reloaded on every `todo_node_changed` and after every write of this client.
 * @spec UTTV-REQ-4
 */
export function subscribeProjects(appId: string): () => void {
  wire()
  const n = projectApps.get(appId) ?? 0
  projectApps.set(appId, n + 1)
  if (n === 0) void loadProjects(appId)
  return () => {
    const c = (projectApps.get(appId) ?? 1) - 1
    if (c <= 0) projectApps.delete(appId)
    else projectApps.set(appId, c)
  }
}

void pollTimer

// ─── Writes ─────────────────────────────────────────────────────────────────

/** Run a write tool, then refresh everything this app shows. */
export async function mutate<T = any>(appId: string, tool: string, input: Record<string, unknown>): Promise<T> {
  try {
    return await callTodo<T>(appId, tool, input)
  } finally {
    scheduleRefresh(appId, 0)
  }
}

/**
 * Create a project node at the root of the tree.
 * @spec UTTV-REQ-4
 */
export async function createProject(appId: string, name: string, description?: string): Promise<{ nodeId: string; name: string }> {
  const res = await mutate<{ node: { nodeId: string; text: string } }>(appId, "add-node", {
    kind: "project",
    text: name,
    ...(description ? { description } : {}),
  })
  return { nodeId: res.node.nodeId, name: res.node.text }
}

/** Optimistic local patch of a tree node (replaced by the next refresh). */
export function patchNode(appId: string, nodeId: string, partial: Partial<TreeNode>): void {
  useTodoStore.getState().patch(appId, (s) => {
    const nodes = s.nodes.map((n) => (n.nodeId === nodeId ? { ...n, ...partial } : n))
    return { nodes, index: buildIndex(nodes) }
  })
}

export function patchDetail(appId: string, nodeId: string, partial: Partial<NodeDetail>): void {
  useTodoStore.getState().patch(appId, (s) =>
    s.details[nodeId] ? { details: { ...s.details, [nodeId]: { ...s.details[nodeId], ...partial } } } : {},
  )
}

export function setLastOpened(appId: string, nodeId: string | null): void {
  if (getSlice(appId).lastOpened === nodeId) return
  useTodoStore.getState().patch(appId, () => ({ lastOpened: nodeId }))
}

export function requestTitleEdit(appId: string, nodeId: string | null): void {
  useTodoStore.getState().patch(appId, () => ({ editTitleFor: nodeId }))
}

/** The tree re-clicked an open node: every detail window showing it pulses ("you already have it here"). */
export function pingNode(appId: string, id: string): void {
  useTodoStore.getState().patch(appId, (s) => ({ ping: { id, n: s.ping.n + 1 } }))
}

export function requestFocus(appId: string, nodeId: string | null): void {
  useTodoStore.getState().patch(appId, (s) => ({ focusRequest: { id: nodeId, n: s.focusRequest.n + 1 } }))
}
