import type { Db } from "mongodb"
import type { Migration } from "./types.js"

/**
 * A missing app is asked for with Requests instead of proposed in words: change
 * that sentence in the stored prompts of both agent cores. A prompt whose
 * operator rewrote the sentence is left as it is.
 *
 * @spec PREQ-REQ-13
 */
const BEFORE =
  "If it is there, propose it; if not, say Teros has no integration for it."
const AFTER =
  "If it is there, ask the user for it with `request-app`, never as text or as a decision; if not, say Teros has no integration for it."
const CORE_IDS = ["agent", "super-agent"]

async function swap(db: Db, from: string, to: string): Promise<void> {
  const cores = db.collection("agent_cores")
  for (const coreId of CORE_IDS) {
    const core = await cores.findOne({ coreId })
    if (!core?.systemPrompt?.includes(from)) continue
    await cores.updateOne(
      { coreId },
      {
        $set: {
          systemPrompt: core.systemPrompt.replace(from, to),
          updatedAt: new Date().toISOString(),
        },
      },
    )
    console.log(`[Migration] ${coreId} systemPrompt updated`)
  }
}

const migration: Migration = {
  description:
    "Say in both agent cores' stored prompts that a missing app is asked for with request-app, leaving the rest as it is.",

  async up(db: Db): Promise<void> {
    await swap(db, BEFORE, AFTER)
  },

  async down(db: Db): Promise<void> {
    await swap(db, AFTER, BEFORE)
  },
}

export default migration
