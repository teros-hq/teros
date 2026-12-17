/**
 * What waits for a person in a workspace, read from where each thing lives:
 * decisions, tool permissions, forms, requests of apps and tasks
 * (docs/specs/client/waiting-for-you.md).
 */
import {
  FORM_TOOL_NAME,
  FormSpecSchema,
  sortWaiting,
  type WaitingAgent,
  type WaitingItem,
  type WaitingToolCall,
} from "@teros/shared"
import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import { waitingTasks } from "../../mca-actions/todo-waiting"
import type { AppRequestService } from "../app-requests/app-request-service"
import type { DecisionService } from "../decisions/decision-service"

/** An item before its agent has a name. */
type Found = WaitingItem extends infer I ? (I extends unknown ? Omit<I, "agent"> : never) : never
type FoundWithAgent = Found & { agentId: string | null }

interface AskingMessage {
  channelId: string
  messageId: string
  timestamp: string
  content: WaitingToolCall & { permissionRequestId?: string; permissionRequestedAt?: string }
}

export interface WaitingServiceDeps {
  decisions: DecisionService
  /** The apps that were asked for and not answered. @spec PREQ-REQ-10 */
  appRequests: Pick<AppRequestService, "waitingFor" | "inChannels" | "agentsOf">
  /**
   * Whether this permission or form was already answered. Its message says so a
   * bit later, when the tool starts: until then it would be asked again.
   */
  answered(requestId: string): boolean
}

/** One thing a conversation waits for. */
export interface ChannelWait {
  kind: "permission" | "form" | "auth"
  pointer: string
  /** The name of the app, in the request of one. */
  title?: string
}

const toolCall = ({ content }: AskingMessage): WaitingToolCall => ({
  toolCallId: content.toolCallId,
  toolName: content.toolName,
  mcaId: content.mcaId,
  appId: content.appId,
  input: content.input ?? {},
  output: content.output,
  irreversible: content.irreversible === true,
})

/** The form is still on screen while its tool result is the marker that showed it: its request. */
function shownForm(output: string | undefined): string | null {
  try {
    const marker = JSON.parse(output ?? "null")
    return marker?.status === "form_displayed" ? String(marker.formRequestId ?? "") : null
  } catch {
    return null
  }
}

export class WaitingService {
  constructor(
    private db: Db,
    private deps: WaitingServiceDeps,
  ) {}

  /** @spec WAIT-REQ-1, WAIT-REQ-2 */
  async list(workspaceId: string, userId: string): Promise<WaitingItem[]> {
    const found = await this.find(workspaceId, userId)
    const agents = await this.deps.appRequests.agentsOf(found.flatMap((f) => (f.agentId ? [f.agentId] : [])))
    return sortWaiting(
      found.map(({ agentId, ...item }) => ({
        ...item,
        agent: agentId ? (agents.get(agentId) ?? null) : null,
      })) as WaitingItem[],
    )
  }

  /** How many wait in each of these workspaces. @spec WAIT-REQ-8 */
  async counts(workspaceIds: string[], userId: string): Promise<Record<string, number>> {
    const counts = await Promise.all(
      workspaceIds.map(async (id) => [id, (await this.find(id, userId)).length] as const),
    )
    return Object.fromEntries(counts)
  }

  private async find(workspaceId: string, userId: string): Promise<FoundWithAgent[]> {
    const groups = await Promise.all([
      this.decisionsOf(workspaceId, userId),
      this.inConversations(workspaceId, userId),
      this.apps(workspaceId, userId),
      waitingTasks(this.db, workspaceId, userId),
    ])
    return groups.flat()
  }

  private async decisionsOf(workspaceId: string, userId: string): Promise<FoundWithAgent[]> {
    const open = await this.deps.decisions.waitingFor(workspaceId, userId)
    return open.map((d) => ({
      kind: "decision",
      id: d.decisionId,
      workspaceId,
      agentId: d.proposedBy.kind === "agent" ? d.proposedBy.id : null,
      since: d.createdAt.getTime(),
      stopped: d.origin.nodeId !== null,
      title: d.question,
      decisionId: d.decisionId,
    }))
  }

  /**
   * What each of these conversations waits for, to mark them: the same things
   * that are in the list. @spec WAIT-REQ-8, ATTN-REQ-5
   */
  async inChannels(channelIds: string[]): Promise<Map<string, ChannelWait[]>> {
    const found = new Map<string, ChannelWait[]>()
    if (!channelIds.length) return found
    const ids = new Set(channelIds)
    const add = (channelId: string, wait: ChannelWait) => {
      if (ids.has(channelId)) found.set(channelId, [...(found.get(channelId) ?? []), wait])
    }
    const [{ permissions, forms }, apps] = await Promise.all([
      this.asking(),
      this.deps.appRequests.inChannels(channelIds),
    ])
    for (const m of permissions)
      add(m.channelId, { kind: "permission", pointer: m.content.permissionRequestId as string })
    for (const m of forms)
      add(m.channelId, { kind: "form", pointer: shownForm(m.content.output) as string })
    for (const r of apps)
      for (const { channelId } of r.askers)
        add(channelId, { kind: "auth", pointer: r.requestId, title: r.appName })
    return found
  }

  /** The tool calls that ask for a permission or show a form, not answered, in any conversation. */
  private async asking(): Promise<{ permissions: AskingMessage[]; forms: AskingMessage[] }> {
    const messages = collection(this.db, COLLECTIONS.channelMessages)
    const [permissions, forms] = (await Promise.all([
      messages.find({ "content.status": "pending_permission" }).toArray(),
      messages
        .find({
          "content.toolName": FORM_TOOL_NAME,
          "content.status": "completed",
          // Answered ones are the many, and stay in the database.
          "content.output": /form_displayed/,
        })
        .toArray(),
    ])) as unknown as [AskingMessage[], AskingMessage[]]
    const waits = (requestId: string | null | undefined) =>
      !!requestId && !this.deps.answered(requestId)
    return {
      permissions: permissions.filter((m) => waits(m.content.permissionRequestId)),
      forms: forms.filter((m) => waits(shownForm(m.content.output))),
    }
  }

  /** Permissions and forms: the tool calls that wait in the person's conversations. */
  private async inConversations(workspaceId: string, userId: string): Promise<FoundWithAgent[]> {
    const { permissions, forms } = await this.asking()
    const channels = await collection(this.db, COLLECTIONS.channels)
      .find(
        {
          channelId: { $in: [...permissions, ...forms].map((m) => m.channelId) },
          workspaceId,
          userId,
          status: "active",
        },
        { projection: { channelId: 1, agentId: 1 } },
      )
      .toArray()
    const agentOf = new Map(channels.map((c) => [String(c.channelId), String(c.agentId)]))
    const base = (m: AskingMessage) => ({
      id: m.messageId,
      workspaceId,
      agentId: agentOf.get(m.channelId) as string,
      stopped: true,
      channelId: m.channelId,
      messageId: m.messageId,
      tool: toolCall(m),
    })
    return [
      ...permissions
        .filter((m) => agentOf.has(m.channelId))
        .map((m) => ({
          ...base(m),
          kind: "permission" as const,
          since: Date.parse(m.content.permissionRequestedAt ?? m.timestamp),
          title: m.content.toolName,
          requestId: m.content.permissionRequestId as string,
        })),
      ...forms
        .filter((m) => agentOf.has(m.channelId))
        .flatMap((m) => {
          const spec = FormSpecSchema.safeParse(m.content.input)
          if (!spec.success) return []
          return {
            ...base(m),
            kind: "form" as const,
            since: Date.parse(m.timestamp),
            title: spec.data.title || spec.data.fields[0].label,
          }
        }),
    ]
  }

  /** One item for all the agents that ask for the same app. @spec PREQ-REQ-10 */
  private async apps(workspaceId: string, userId: string): Promise<FoundWithAgent[]> {
    const open = await this.deps.appRequests.waitingFor(workspaceId, userId)
    if (!open.length) return []
    const ids = open.flatMap((r) => r.askers.map((a) => a.agentId))
    const agents = await this.deps.appRequests.agentsOf(ids)
    return open.map((r) => ({
      kind: "app",
      id: r.requestId,
      workspaceId,
      agentId: r.askers[0].agentId,
      since: r.createdAt.getTime(),
      stopped: true,
      title: r.appName,
      requestId: r.requestId,
      mcaId: r.mcaId,
      // An agent may ask from several conversations.
      agents: [...new Set(r.askers.map((a) => a.agentId))].map((id) => agents.get(id) as WaitingAgent),
      step: r.step,
      connects: r.connects,
    }))
  }
}
