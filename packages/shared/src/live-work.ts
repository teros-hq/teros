/**
 * The workspace's live work as an Agent App reads it, the links it carries and
 * who a task waits for (docs/specs/agent-apps/20261213_agent-app-live-work.md).
 */

/** Who does or reviews a task. */
export interface WorkPerson {
  kind: "user" | "agent"
  id: string
}

/** Why a task is in "For you". @spec TASKW-REQ-4 */
export type WaitsFor = "asking" | "review" | "mine"

/**
 * The group of "For you" a task is in for a person; null when it does not wait
 * for them. The rule of the Tasks window and of `list-work`. Archived tasks are
 * the caller's to leave out.
 * @spec TASKW-REQ-4, AAWORK-REQ-4
 */
export function taskWaitsFor(
  task: { state: string | null; assignee?: WorkPerson | null; reviewer?: WorkPerson | null },
  userId: string | null,
): WaitsFor | null {
  if (!userId) return null
  const isThem = (who: WorkPerson | null | undefined) => who?.kind === "user" && who.id === userId
  const onThem = isThem(task.reviewer) || (task.assignee?.kind === "agent" && !task.reviewer)
  if (task.state === "blocked") return onThem ? "asking" : null
  if (task.state === "review") return onThem ? "review" : null
  if (task.state === "done" || task.state === "cancelled") return null
  return isThem(task.assignee) ? "mine" : null
}

/** A task or a decision of Teros that an app's link names. */
export interface WorkTarget {
  kind: "task" | "decision"
  workspaceId: string
  id: string
}

/**
 * The link to a task or a decision: outside an app's window it opens the workspace.
 * @spec AAWORK-REQ-5
 */
export function workLink(appUrl: string, { kind, workspaceId, id }: WorkTarget): string {
  const base = appUrl.replace(/\/+$/, "")
  return `${base}/workspace/${encodeURIComponent(workspaceId)}?${kind}=${encodeURIComponent(id)}`
}

/**
 * What a link names, or null when it is any other link. Only the path counts:
 * the desktop app does not run at the web's address.
 * @spec AAWORK-REQ-5
 */
export function parseWorkLink(link: string): WorkTarget | null {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  const workspaceId = /^\/workspace\/([^/]+)\/?$/.exec(url.pathname)?.[1]
  if (!workspaceId) return null
  for (const kind of ["task", "decision"] as const) {
    const id = url.searchParams.get(kind)
    if (id) return { kind, workspaceId: decodeURIComponent(workspaceId), id }
  }
  return null
}
