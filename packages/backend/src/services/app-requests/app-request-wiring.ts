/** The requests of apps connected to the rest of Teros. */
import type { UserId } from "@teros/shared"
import type { Db } from "mongodb"
import type { McaOAuth } from "../../auth/mca-oauth"
import type { ChannelManager } from "../channel-manager"
import type { McaService } from "../mca-service"
import type { PubSubService } from "../pubsub-service"
import { installSetupGap } from "../setup/setup-service"
import { waitingForAnswer } from "../task-waits"
import type { TodoAutoplayService } from "../todo-autoplay-service"
import type { WorkspaceService } from "../workspace-service"
import { AppRequestService } from "./app-request-service"
import { blockTaskForApp, deliverAppAnswer } from "./app-request-task"

/** How often the app is looked at for what changed elsewhere. @spec PREQ-REQ-8 */
const SWEEP_EVERY_MS = 3_000

export interface AppRequestWiring {
  db: Db
  mcas: McaService
  oauth: McaOAuth
  workspaces: WorkspaceService
  autoplay: TodoAutoplayService
  channelManager: ChannelManager
  pubSub: PubSubService
  /** What this conversation waits for has changed. */
  announce(channelId: string): void
}

export function createAppRequestService(w: AppRequestWiring): AppRequestService {
  const broadcast = (workspaceId: string, event: Record<string, unknown>) => {
    w.pubSub.broadcastToWorkspace(workspaceId, event as never).catch((err) => {
      console.error("[app-requests] broadcast failed:", err)
    })
  }
  return new AppRequestService(w.db, {
    mcas: w.mcas,
    authOf: (userId, appId, mca) => w.oauth.getAuthStatus(userId, appId, mca),
    needsSetup: (mca) => installSetupGap(mca) !== null,
    canWrite: (workspaceId, userId) => w.workspaces.canWrite(workspaceId, userId),
    canAccessChannel: (channelId, userId) =>
      w.channelManager.canAccessChannel(channelId as never, userId as UserId),
    blockTask: (request, asker) => blockTaskForApp(w.db, w.autoplay, request, asker),
    taskWaits: async (workspaceId, nodeId) =>
      (await waitingForAnswer(w.db, workspaceId, [nodeId])).size > 0,
    deliver: (request, asker) => deliverAppAnswer(w.db, w.autoplay, request, asker),
    installed: async (workspaceId, app, mca) =>
      broadcast(workspaceId, {
        type: "app.installed",
        ownerId: workspaceId,
        app: {
          appId: app.appId,
          name: app.name,
          mcaId: app.mcaId,
          mcaName: mca.name,
          description: mca.description,
          icon: mca.icon,
          category: mca.category,
          status: app.status,
          volumes: app.volumes,
        },
      }),
    broadcast,
    changedIn: w.announce,
    now: () => new Date(),
  })
}

/** Returns the function that stops it. @spec PREQ-REQ-8 */
export function startSweepingAppRequests(service: AppRequestService): () => void {
  let running = false
  const timer = setInterval(() => {
    if (running) return
    running = true
    service
      .sweep()
      .catch((err) => console.error("[app-requests] sweep failed:", err))
      .finally(() => {
        running = false
      })
  }, SWEEP_EVERY_MS)
  return () => clearInterval(timer)
}
