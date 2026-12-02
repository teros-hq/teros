import type { AgentData } from "../../../services/AgentApi"
import { getTerosClient } from "../../../services/terosClientSingleton"
import { useChatStore } from "../../../store/chatStore"
import { useTilingStore } from "../../../store/tilingStore"
import { useWorkspaceStore } from "../../../store/workspaceStore"

export type IriaTopic = "general" | "memory" | "voice" | "mail" | "privacy"
export type IriaQuestionKind = "explain" | "act" | "guide"
export type IriaQuestion = { text: string; kind: IriaQuestionKind }

export const SETUP_TOPICS: readonly IriaTopic[] = ["general", "memory", "voice", "mail", "privacy"]

export function isSetupTopic(value: unknown): value is IriaTopic {
  return typeof value === "string" && (SETUP_TOPICS as readonly string[]).includes(value)
}

export type IriaAgent = Pick<AgentData, "agentId" | "name" | "avatarUrl">

export function pickIria(agents: AgentData[]): IriaAgent | null {
  const superAgents = agents.filter((a) => !a.workspaceId)
  const pick = superAgents.find((a) => a.name.trim().toLowerCase() === "iria") ?? superAgents[0] ?? null
  return pick ? { agentId: pick.agentId, name: pick.name, avatarUrl: pick.avatarUrl } : null
}

let cached: Promise<IriaAgent | null> | null = null

export function resolveIria(): Promise<IriaAgent | null> {
  if (!cached) {
    cached = getTerosClient()
      .agent.listAgents()
      .then((r) => pickIria(r.agents ?? []))
      .catch(() => null)
    cached.then((agent) => {
      if (!agent) cached = null
    })
  }
  return cached
}

export function forgetIria(): void {
  cached = null
}

async function workspaceFor(): Promise<string | undefined> {
  const active = useWorkspaceStore.getState().activeWorkspaceId
  if (active) return active
  const { workspaces } = await getTerosClient().workspace.listWorkspaces()
  return (workspaces.find((w: { type?: string }) => w.type === "private") ?? workspaces[0])?.workspaceId
}

export async function openIriaChat(question: string, topic: IriaTopic): Promise<string | null> {
  const text = question.trim()
  if (!text) return null
  const agent = await resolveIria()
  if (!agent) return null
  const workspaceId = await workspaceFor()
  const result = await getTerosClient().channel.createWithMessage({
    agentId: agent.agentId,
    content: { type: "text", text },
    workspaceId,
    metadata: { name: text, setupTopic: topic },
  })
  useChatStore.getState().updateChannel(result.channelId, { setupTopic: topic })
  useTilingStore
    .getState()
    .openWindow("chat", { channelId: result.channelId, agentId: agent.agentId, agentName: agent.name, workspaceId })
  return result.channelId
}
