/**
 * A boolean GLOBAL feature flag cached in-memory, refreshed on a timer.
 *
 * `FeatureFlagService.resolve` is async (a Mongo lookup). The F3a export gate is
 * evaluated once per finished turn and must be synchronous and O(1) — resolving
 * per turn would be one query per turn. This resolves the flag on a fixed
 * cadence and hands back a sync getter (the plan's "flag resolved once per
 * batch", generalized to a fixed interval so it is independent of batch size).
 *
 * The getter starts at the registry default so a flag that ships on (the Teros
 * Guard) is on before the first refresh. On a resolve error the last known
 * value is kept (never flips the flag on a blip).
 * The timer is `unref`'d so it never keeps the process alive.
 *
 * Reused by F3b for `observability.latitude-export-content`.
 */

import { getFeatureFlagDefinition } from "@teros/shared"
import type { FeatureFlagService } from "./feature-flag-service.js"

export interface CachedFlag {
  /** Last resolved value. Synchronous, O(1). */
  get(): boolean
  /** Stop the refresh timer (call on shutdown). */
  stop(): void
}

export function createCachedGlobalFlag(
  flags: FeatureFlagService,
  key: string,
  opts: { intervalMs?: number; onError?: (err: unknown) => void } = {},
): CachedFlag {
  const definition = getFeatureFlagDefinition(key)
  if (!definition) return { get: () => false, stop: () => {} }
  let value = definition.type === "boolean" && definition.defaultValue === true

  const refresh = async (): Promise<void> => {
    try {
      value = (await flags.resolve(key, {})) === true
    } catch (err) {
      // Keep the last known value — a transient resolve error must not toggle it.
      opts.onError?.(err)
    }
  }

  void refresh()
  const timer = setInterval(() => void refresh(), opts.intervalMs ?? 30_000)
  timer.unref?.()

  return {
    get: () => value,
    stop: () => clearInterval(timer),
  }
}
