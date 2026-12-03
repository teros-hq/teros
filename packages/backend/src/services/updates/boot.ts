/**
 * Wires community updates into the backend. On cloud nothing is created: no service, no
 * document, no timer, no request.
 *
 * @spec UPD-REQ-4 UPD-REQ-29 UPD-REQ-41
 */

import { isCloudEdition } from "@teros/shared"
import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import { readTerosVersion } from "../telemetry/boot"
import { UpdateRunner } from "./update-runner"
import { UpdateService } from "./update-service"
import { UpdateStore } from "./update-store"

/** A turn left `running` by a crash must not block updates forever. */
const RUNNING_TURN_MAX_AGE_MS = 6 * 60 * 60_000

/**
 * Whether an agent turn is running anywhere on the install: a user message whose queue state is
 * `running`, created in the last six hours.
 * @spec UPD-REQ-37 UPD-REQ-38
 */
export function turnsRunningIn(db: Db, now: () => number = Date.now): () => Promise<boolean> {
  return async () => {
    const found = await collection(db, COLLECTIONS.sessionMessages).findOne(
      {
        "info.role": "user",
        "info.meta.queueState": "running",
        "info.time.created": { $gte: now() - RUNNING_TURN_MAX_AGE_MS },
      },
      { projection: { _id: 1 }, maxTimeMS: 5000 },
    )
    return found !== null
  }
}

/**
 * Test addresses from the backend's environment; empty or unset means get.teros.ai.
 * @spec UPD-REQ-29
 */
export function updateAddresses(env: Record<string, string | undefined>): {
  manifestUrl: string | undefined
  installUrl: string | undefined
} {
  return {
    manifestUrl: env.TEROS_UPDATE_URL?.trim() || undefined,
    installUrl: env.TEROS_INSTALL_URL?.trim() || undefined,
  }
}

let instance: UpdateService | null = null

export function getUpdateService(): UpdateService | null {
  return instance
}

export function bootUpdates(
  db: Db,
  isCloud: () => boolean = isCloudEdition,
  env = process.env,
): UpdateService | null {
  if (isCloud()) return null
  if (instance) return instance
  const runningVersion = readTerosVersion()
  instance = new UpdateService({
    store: new UpdateStore(db),
    runner: new UpdateRunner({
      // Compose passes the install folder's absolute path on the host (docker-compose.yml).
      installDir: env.TEROS_INSTALL_DIR?.trim() || null,
      installName: env.TEROS_INSTALL?.trim() || "teros",
      runningVersion,
    }),
    runningVersion,
    turnsRunning: turnsRunningIn(db),
    ...updateAddresses(env),
    env,
  })
  void instance.start()
  return instance
}
