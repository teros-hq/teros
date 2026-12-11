import { describe, expect, it } from "bun:test"
import { isOfferedInEdition, type MCAManifest, validateMCAManifest } from "@teros/shared"
import { manifestToCatalogEntry } from "../../src/scripts/sync-mcas"

function manifest(editions?: string[]): unknown {
  return {
    id: "mca.example.editions",
    name: "Editions example",
    version: "1.0.0",
    description: "An app limited to some editions.",
    type: "system",
    icon: "icon.svg",
    category: "system",
    entrypoint: "src/index.ts",
    network: "none",
    author: { name: "Teros", email: "hello@teros.ai" },
    availability: {
      enabled: true,
      multi: false,
      system: false,
      hidden: false,
      role: "admin",
      ...(editions ? { editions } : {}),
    },
    runtime: { transport: "http", containerMode: "per-app" },
    layers: {
      tools: true,
      events: false,
      ui: false,
      permissions: false,
      auth: false,
      agent: false,
    },
  }
}

function entryOn(editions: string[] | undefined, edition: "cloud" | "self-hosted") {
  const result = validateMCAManifest(manifest(editions))
  expect(result.valid).toBe(true)
  return manifestToCatalogEntry(
    result.manifest as MCAManifest,
    "mca.example.editions",
    [],
    [],
    [],
    undefined,
    edition,
  )
}

describe("MCA editions", () => {
  it("[CADM-AC-1] an app limited to the community edition is stored disabled on cloud and enabled on community", () => {
    expect(entryOn(["self-hosted"], "cloud").availability.enabled).toBe(false)
    expect(entryOn(["self-hosted"], "self-hosted").availability.enabled).toBe(true)
  })

  it("an app with no editions list is offered on every edition", () => {
    expect(entryOn(undefined, "cloud").availability.enabled).toBe(true)
    expect(entryOn(undefined, "self-hosted").availability.enabled).toBe(true)
    expect(isOfferedInEdition(undefined, "cloud")).toBe(true)
  })

  it("rejects an editions value that names no edition", () => {
    expect(validateMCAManifest(manifest(["enterprise"])).valid).toBe(false)
  })
})
