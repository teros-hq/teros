import type { AppRequestRef } from "../../services/AppRequestApi"
import { getShortToolName } from "../mca/primitives/utils"

/** The tools that ask for an app: the one of Requests, and the one of Teros Core. @spec PREQ-REQ-10 */
const ASKS: Record<string, string> = {
  "mca.teros.requests": "request-app",
  "mca.teros.core": "show-app-auth",
}

/** The request a call made, read from its result. Null when it made none. @spec PREQ-REQ-6 */
export function askedApp(tool: {
  mcaId?: string
  toolName: string
  output?: string
}): AppRequestRef | null {
  // The name comes with that of the installed app before it: `requests_request-app`.
  const name = getShortToolName(tool.toolName)
  if (!tool.mcaId || ASKS[tool.mcaId] !== name || !tool.output) return null
  try {
    const { workspaceId, requestId } = JSON.parse(tool.output)
    return typeof workspaceId === "string" && typeof requestId === "string"
      ? { workspaceId, requestId }
      : null
  } catch {
    return null
  }
}
