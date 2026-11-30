/**
 * The projects of a workspace's Tasks tree, live: the project nodes as
 * `list-projects` returns them, archived ones included (each view sets them
 * apart). Shared by the navbar and Home — the Tasks window's Projects view
 * reads the same store slice.
 *
 * @spec TASKW-REQ-6
 * @spec UTTV-REQ-4
 * @spec UTTV-REQ-9
 */
import { useCallback, useEffect } from "react"
import { reloadProjectsIfFailed, subscribeProjects, useAppSlice } from "./todoStore"
import { useTodoApp } from "./useTodoApp"

export function useProjects(workspaceId?: string | null) {
  const app = useTodoApp({ workspaceId: workspaceId ?? undefined })
  const appId = app.status === "ready" ? app.appId : null
  useEffect(() => (appId ? subscribeProjects(appId) : undefined), [appId])
  const projects = useAppSlice(appId, (s) => s.projects)
  const status = useAppSlice(appId, (s) => s.projectsStatus)
  const { retry } = app
  /** Load again whatever failed: the app lookup, or the list itself (UTTV-REQ-9). */
  const reloadIfFailed = useCallback(() => {
    if (appId) reloadProjectsIfFailed(appId)
    else retry()
  }, [appId, retry])
  return {
    reloadIfFailed,
    /** The workspace's todo-list app, null until resolved or when it is not installed. */
    appId,
    appStatus: app.status,
    workspaceId: app.workspaceId,
    projects,
    loading: app.status === "resolving" || (!!appId && status === "loading"),
  }
}
