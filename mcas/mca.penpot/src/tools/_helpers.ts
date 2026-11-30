/**
 * Shared helpers for mca.penpot tool handlers.
 */

import type { ToolContext } from "@teros/mca-sdk"
import { PenpotError } from "../lib/errors"

/** Read user secrets, tolerating a backend that hasn't provisioned any yet. */
export async function getUserSecretsSafe(context: ToolContext): Promise<Record<string, string>> {
  try {
    return (await context.getUserSecrets()) ?? {}
  } catch (err) {
    // Almost always the backend secrets callback being unreachable. Log it, then
    // return {} so the caller surfaces a precise "PENPOT_MCP_TOKEN is not
    // configured" only when the token genuinely isn't there.
    console.error(
      "[mca.penpot] getUserSecrets() failed — cannot read user secrets:",
      err instanceof Error ? err.message : String(err),
    )
    return {}
  }
}

/** Clamp an optional numeric limit into [1, max], defaulting when absent/invalid. */
export function clampLimit(limit: unknown, fallback: number, max: number): number {
  const n = typeof limit === "number" ? limit : Number(limit)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(Math.floor(n), max)
}

/** Re-export so tool files have a single import for coded errors. */
export { PenpotError }
