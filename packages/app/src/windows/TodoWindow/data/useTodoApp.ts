/**
 * Resolve the todo-list app of a workspace (audit F5: re-resolves when the
 * active workspace changes instead of latching "not installed").
 *
 * A lookup that fails is tried again when the client connects: the navbar
 * lists the tree's projects (UTTV-REQ-4) and mounts before the socket is up.
 */
import { useCallback, useEffect, useState } from "react"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useWorkspaceStore } from "../../../store/workspaceStore"

export type TodoAppStatus = "resolving" | "ready" | "notInstalled" | "noWorkspace" | "error"

const MCA_ID = "mca.teros.todo-list"
const cache = new Map<string, string | null>()

export function useTodoApp(props: { workspaceId?: string; appId?: string }) {
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId)
  const workspaceId = props.workspaceId ?? activeWorkspaceId ?? null
  const [state, setState] = useState<{ status: TodoAppStatus; appId: string | null; ws: string | null }>(() => {
    if (props.appId) return { status: "ready", appId: props.appId, ws: workspaceId }
    if (workspaceId && cache.has(workspaceId)) {
      const id = cache.get(workspaceId) ?? null
      return { status: id ? "ready" : "notInstalled", appId: id, ws: workspaceId }
    }
    return { status: "resolving", appId: null, ws: workspaceId }
  })
  /** Bumped by `retry`: resolves the app again after a failed lookup (UTTV-REQ-9). */
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (props.appId) {
      setState({ status: "ready", appId: props.appId, ws: workspaceId })
      return
    }
    if (!workspaceId) {
      setState({ status: "noWorkspace", appId: null, ws: null })
      return
    }
    let cancelled = false
    if (cache.has(workspaceId)) {
      const id = cache.get(workspaceId) ?? null
      setState({ status: id ? "ready" : "notInstalled", appId: id, ws: workspaceId })
    } else {
      setState({ status: "resolving", appId: null, ws: workspaceId })
    }
    const client = getTerosClient()
    let failed = false
    const resolve = () => {
      failed = false
      client.workspace
        .listWorkspaceApps(workspaceId)
        .then(({ apps }: { apps: Array<{ appId: string; mcaId: string }> }) => {
          if (cancelled) return
          const found = apps.find((a) => a.mcaId === MCA_ID)
          cache.set(workspaceId, found?.appId ?? null)
          setState({ status: found ? "ready" : "notInstalled", appId: found?.appId ?? null, ws: workspaceId })
        })
        .catch(() => {
          failed = true
          if (!cancelled && !cache.has(workspaceId)) setState({ status: "error", appId: null, ws: workspaceId })
        })
    }
    resolve()
    const onConnected = () => {
      if (failed && !cancelled) resolve()
    }
    client.on("connected", onConnected)
    return () => {
      cancelled = true
      client.off("connected", onConnected)
    }
  }, [props.appId, workspaceId, attempt])

  /**
   * Look the app up again when the last lookup failed; nothing otherwise.
   * @spec UTTV-REQ-9
   */
  const retry = useCallback(() => {
    if (state.status === "error") setAttempt((n) => n + 1)
  }, [state.status])

  return { ...state, workspaceId, retry }
}
