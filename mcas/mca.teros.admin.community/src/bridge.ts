/**
 * Backend bridge — the only way this app touches the install.
 *
 * Every tool call is a `domain_request` over the MCA WebSocket to an
 * `admin-community.*` action, with the tool's acting identity, so the backend checks
 * that the person behind the turn is an admin of the install. The manifest's
 * `backend.actions` is the allowlist the backend enforces.
 *
 * `setBridge` lets tests inject a fake transport.
 */
import { createWebSocketClient, type McaWebSocketClient, type ToolContext } from "@teros/mca-sdk"

export type BridgeCall = (
  action: string,
  params: Record<string, unknown>,
  actor: { userId?: string; agentId?: string; channelId?: string },
  timeoutMs: number,
) => Promise<unknown>

let wsClient: McaWebSocketClient | undefined
let wsConnected = false
let override: BridgeCall | undefined

export function setBridge(fn: BridgeCall | undefined): void {
  override = fn
}

export function isWsConnected(): boolean {
  return wsConnected && wsClient?.connected === true
}

export async function initializeWsClient(): Promise<void> {
  wsClient = createWebSocketClient()
  wsClient.on("disconnected", (code, reason) => {
    console.error(`🔌 [Teros Admin] Disconnected from backend: ${code} ${reason}`)
    wsConnected = false
  })
  wsClient.on("command", (command) => {
    if (command.command === "shutdown") {
      process.exit(0)
    } else if (command.command === "health_check") {
      wsClient?.sendHealthUpdate(wsConnected ? "ready" : "not_ready")
    }
  })
  try {
    await wsClient.connect()
    wsConnected = true
    wsClient.sendHealthUpdate("ready")
  } catch (error) {
    wsConnected = false
    console.error(
      `⚠️ [Teros Admin] WebSocket connection failed: ${error instanceof Error ? error.message : error}`,
    )
  }
}

/**
 * Calls an `admin-community.*` backend action as the tool's acting identity.
 * @spec CADM-REQ-1
 */
export async function callBackend<T = unknown>(
  context: ToolContext,
  action: string,
  params: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  const exec = context.execution
  const actor = { userId: exec.userId, agentId: exec.agentId, channelId: exec.channelId }
  if (override) return (await override(action, params, actor, timeoutMs)) as T
  if (!wsClient || !isWsConnected()) {
    throw new Error("Teros Admin is not connected to the backend. Retry in a few seconds.")
  }
  return wsClient.domainRequest<T>(action, params, actor, timeoutMs)
}
