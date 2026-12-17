/**
 * The request of an app as the person sees it, kept up to date: answered in one
 * place, it changes in all (PREQ-REQ-6).
 */
import type { AppRequestCard } from "@teros/shared"
import { useCallback, useEffect, useState } from "react"
import type { AppRequestRef } from "../../services/AppRequestApi"
import { getTerosClient } from "../../services/terosClientSingleton"

/** `asked`: the ids given to the conversations, when the request passed to another person. */
type Changed = AppRequestRef & { asked: string[] }

/** @spec PREQ-REQ-6 */
export function useAppRequest({ workspaceId, requestId }: AppRequestRef) {
  const [request, setRequest] = useState<AppRequestCard | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(async () => {
    try {
      setRequest((await getTerosClient().appRequest.get({ workspaceId, requestId })).request)
      setFailed(false)
    } catch (e) {
      console.error("[requests] could not load", requestId, e)
      setFailed(true)
    }
  }, [workspaceId, requestId])

  useEffect(() => {
    const client = getTerosClient()
    const onChanged = (event: unknown) => {
      const { requestId: changed, asked } = event as Changed
      if (changed === requestId || asked.includes(requestId)) void load()
    }
    void load()
    client.on("app-request.changed", onChanged)
    // What changed while the connection was down is read again.
    client.on("connected", load)
    return () => {
      client.off("app-request.changed", onChanged)
      client.off("connected", load)
    }
  }, [requestId, load])

  return { request, setRequest, failed, reload: load }
}

/** The open requests a task waits for. @spec PREQ-REQ-6 */
export function useTaskAppRequests(
  workspaceId: string | undefined,
  nodeId: string | undefined,
  waiting: boolean,
): string[] {
  const [ids, setIds] = useState<string[]>([])
  useEffect(() => {
    if (!workspaceId || !nodeId || !waiting) {
      setIds([])
      return
    }
    const client = getTerosClient()
    let gone = false
    const load = async () => {
      try {
        const { requestIds } = await client.appRequest.ofTask(workspaceId, nodeId)
        if (!gone) setIds(requestIds)
      } catch (e) {
        console.error("[requests] could not load those of the task", nodeId, e)
      }
    }
    void load()
    client.on("app-request.changed", load)
    return () => {
      gone = true
      client.off("app-request.changed", load)
    }
  }, [workspaceId, nodeId, waiting])
  return ids
}
