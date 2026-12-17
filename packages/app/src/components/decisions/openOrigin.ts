import { getTerosClient } from "../../services/terosClientSingleton"
import { useMessageTargetStore } from "../../store/messageTargetStore"
import { useTilingStore } from "../../store/tilingStore"

const TASKS_MCA = "mca.teros.todo-list"

/** A place in Teros: a message of a conversation, or a task. */
export type Origin =
  | { kind: "conversation"; channelId: string; messageId: string | null }
  | { kind: "task"; nodeId: string | null }

/** Opens the task or the conversation something comes from. @spec DECI-REQ-12, WAIT-REQ-5 */
export async function openOrigin(workspaceId: string, origin: Origin): Promise<void> {
  const { openWindow } = useTilingStore.getState()
  if (origin.kind === "conversation") {
    if (origin.messageId) useMessageTargetStore.getState().aim(origin.channelId, origin.messageId)
    openWindow("chat", { channelId: origin.channelId }, false)
    return
  }
  const { apps } = await getTerosClient().workspace.listWorkspaceApps(workspaceId)
  const tasks = apps.find((a: { mcaId: string }) => a.mcaId === TASKS_MCA)
  if (!tasks) throw new Error(`Workspace ${workspaceId} has a task and no task app`)
  openWindow("todo-node", { workspaceId, appId: tasks.appId, nodeId: origin.nodeId }, false)
}
