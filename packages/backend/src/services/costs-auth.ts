import { createHash } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { Db } from "mongodb"

export function resolveCostsApiKeyFrom(
  _secretValue: string | null | undefined,
  _envValue: string | null | undefined,
): string | null {
  return null
}

export function resolveCostsEnv(
  _serverBaseUrl: string | undefined,
  nodeEnv: string | undefined,
  _override: string | undefined,
): string {
  return nodeEnv === "production" ? "prod" : "dev"
}

export interface ApiKeyScopeCheck {
  violation: boolean
  path: string
  keyFingerprint: string | null
}

export function checkApiKeyScope(req: IncomingMessage, url: string): ApiKeyScopeCheck {
  const path = url.split("?")[0]
  const raw = req.headers["x-api-key"]
  const presented = (Array.isArray(raw) ? raw[0] : raw)?.trim()
  if (!presented) return { violation: false, path, keyFingerprint: null }
  return {
    violation: true,
    path,
    keyFingerprint: createHash("sha256").update(presented).digest("hex").slice(0, 12),
  }
}

export interface CostsAccessLogEntry {
  timestamp: Date
  endpoint: string
  env: string
  ip?: string | null
  userAgent?: string | null
  outcome: string
  status: number
  keyFingerprint?: string | null
}

class CostsAccessLogger {
  init(_db: Db): void {}

  log(_entry: CostsAccessLogEntry): void {}
}

export const costsAccessLogger = new CostsAccessLogger()
