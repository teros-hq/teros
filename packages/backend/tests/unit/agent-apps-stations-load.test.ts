/**
 * AGENT_APPS_STATIONS is read when backend config loads. Invalid JSON throws
 * there. An empty value is an empty map, and the throw is not replaced with {}.
 *
 * @spec ASTAT-REQ-1
 */
import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { join } from "node:path"

const backend = join(import.meta.dir, "../..")

function loadStations(raw: string | undefined) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== "AGENT_APPS_STATIONS" && key !== "NODE_ENV") env[key] = value
  }
  env.NODE_ENV = "production"
  env.MCA_BASE_PATH = "/tmp/teros-mcas"
  if (raw !== undefined) env.AGENT_APPS_STATIONS = raw
  return spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      "import { config } from './src/config.ts'; console.log(JSON.stringify(config.agentApps.stations))",
    ],
    { cwd: backend, env, encoding: "utf8", timeout: 60_000 },
  )
}

describe("backend config loads AGENT_APPS_STATIONS", () => {
  it("[ASTAT-AC-1] unset or empty is an empty map", () => {
    for (const raw of [undefined, "", "   "]) {
      const out = loadStations(raw)
      expect(out.status, `${out.stderr}`).toBe(0)
      expect(out.stdout.trim()).toBe("{}")
    }
  })

  it("[ASTAT-AC-1] invalid JSON throws when config loads and is not replaced with {}", () => {
    const out = loadStations("{")
    const text = `${out.stdout}\n${out.stderr}`
    expect(out.status).not.toBe(0)
    expect(text).toContain("AGENT_APPS_STATIONS")
    expect(out.stdout.trim()).not.toBe("{}")
  })
})
