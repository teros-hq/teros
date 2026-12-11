/**
 * List how installed apps are exposed to the agent.
 *
 * Exposure is decided in code (`isDirectExposureMca`): system capabilities
 * and `mca.teros.core` are direct; every other app is behind the proxy
 * meta-tools. `App.toolExposure` is not read. `--mode` no longer writes it.
 *
 * Usage:
 *   npx tsx --tsconfig packages/backend/tsconfig.json scripts/set-tool-exposure.ts [--workspace work_x]
 */

import { isDirectExposureMca } from "@teros/shared"
import { config as dotenvConfig } from "dotenv"
import { MongoClient } from "mongodb"

dotenvConfig()

const MONGO_URI = process.env.MONGODB_URI || "mongodb://localhost:27017"
const DB_NAME = "teros"

function argValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag)
  return idx > -1 ? process.argv[idx + 1] : undefined
}

const WS_FILTER = argValue("--workspace")

async function main() {
  if (argValue("--mode") || argValue("--app") || argValue("--mca")) {
    console.error(
      "Tool exposure is not a per-app setting anymore. System capabilities and mca.teros.core are direct; every other installed app is proxied. Run without --mode/--app/--mca to list that decision.",
    )
    process.exit(1)
  }

  const client = new MongoClient(MONGO_URI)
  await client.connect()
  try {
    const apps = client.db(DB_NAME).collection("apps")
    const filter: Record<string, unknown> = { status: "active" }
    if (WS_FILTER) filter.ownerId = WS_FILTER
    const all = await apps
      .find(filter, { projection: { appId: 1, name: 1, mcaId: 1, ownerId: 1 } })
      .sort({ ownerId: 1, name: 1 })
      .toArray()
    for (const app of all) {
      const exposure = isDirectExposureMca(String(app.mcaId)) ? "direct" : "proxy "
      console.log(`${exposure}  ${app.appId}  ${app.name}  (${app.mcaId})  ws=${app.ownerId}`)
    }
    console.log(
      `\n${all.length} apps. direct = system capability or mca.teros.core; everything else is proxied.`,
    )
  } finally {
    await client.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
