import type { IncomingMessage, ServerResponse } from "http"
import type { Db } from "mongodb"

export interface CostsRoutesConfig {
  db: Db
  apiKey: string | null
  env: string
  rateLimitPerMin?: number
  trustProxy?: boolean
  now?: () => number
}

export function createCostsRoutes(_cfg: CostsRoutesConfig) {
  return async function handleCostsRoutes(
    _req: IncomingMessage,
    _res: ServerResponse,
    _url: string,
  ): Promise<boolean> {
    return false
  }
}
