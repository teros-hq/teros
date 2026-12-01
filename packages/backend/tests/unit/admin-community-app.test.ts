/**
 * The Community Admin App as shipped in mcas/: its manifest, its tool definitions and
 * the permissions an install seeds from them.
 */
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { type MCAManifest, validateMCAManifest } from "@teros/shared"
import { manifestToCatalogEntry } from "../../src/scripts/sync-mcas"
import { installSeedPermission } from "../../src/types/permissions"

const DIR = resolve(import.meta.dir, "../../../../mcas/mca.teros.admin.community")
const manifestJson = JSON.parse(readFileSync(join(DIR, "manifest.json"), "utf8"))
const tools = JSON.parse(readFileSync(join(DIR, "tools.json"), "utf8")).tools as Array<{
  name: string
  inputSchema: { properties?: Record<string, unknown> }
  annotations?: { readOnlyHint?: boolean }
}>

const READING = [
  "-health-check",
  "status",
  "list-setup-rows",
  "read-setup-row",
  "local-service-status",
  "show-setup-row-form",
  // Setup with Iria (SIRIA-REQ-3): looking at the state and following a job.
  "check-setup",
  "setup-progress",
  // Testing a row changes nothing a person keeps (a safe write): it runs without asking,
  // so Iria can test and then ask whether the email arrived (SIRIA).
  "test-setup-row",
]
const CHANGING = [
  "reload",
  "sync-catalog",
  "save-setup-row",
  "clear-setup-row",
  "local-service",
  "set-telemetry",
  // Setup with Iria (SIRIA-REQ-4): turning an area on, always behind a confirmation.
  "enable-memory",
  "enable-voice",
]

describe("Community Admin App (mca.teros.admin.community)", () => {
  it("[CADM-AC-1] is an admin-only app offered on the community edition and not on cloud", () => {
    const result = validateMCAManifest(manifestJson)
    expect(result.valid).toBe(true)
    const manifest = result.manifest as MCAManifest
    expect(manifest.availability.role).toBe("admin")
    const entry = (edition: "cloud" | "self-hosted") =>
      manifestToCatalogEntry(manifest, "mca.teros.admin.community", [], [], [], undefined, edition)
    expect(entry("self-hosted").availability.enabled).toBe(true)
    expect(entry("cloud").availability.enabled).toBe(false)
  })

  it("may call only the admin-community actions and the Setup memory actions Iria uses", () => {
    expect(manifestJson.backend.actions).toEqual([
      "admin-community.*",
      "setup.memory-state",
      "setup.memory-pull",
      "setup.memory-activate",
    ])
  })

  it("[CADM-AC-6] no tool takes a secret as an argument", () => {
    for (const tool of tools) {
      for (const name of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(name, `${tool.name}.${name}`).not.toMatch(/secret|password|token|key/i)
      }
    }
  })

  it("[CADM-AC-7] changing tools ask before running and reading tools do not", () => {
    expect(tools.map((t) => t.name).sort()).toEqual([...READING, ...CHANGING].sort())
    for (const tool of tools) {
      const expected = READING.includes(tool.name) ? "allow" : "ask"
      expect(installSeedPermission(tool as never), tool.name).toBe(expected)
    }
  })
})
