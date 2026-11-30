import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { McaOAuth } from "../../src/auth/mca-oauth"
import type { McpCatalogEntry } from "../../src/types/database"

function oauth2Mca(): McpCatalogEntry {
  return {
    mcaId: "mca.google.gmail",
    name: "Gmail",
    description: "",
    execution: { command: "bun", args: ["src/index.ts"] },
    availability: { enabled: true, multi: false, system: false, hidden: false, role: "user" },
    systemSecrets: ["CLIENT_ID", "CLIENT_SECRET"],
    userSecrets: [],
    auth: {
      type: "oauth2",
      provider: "google",
      authorizeUrl: "https://example.com/authorize",
      tokenUrl: "https://example.com/token",
      scopes: [],
    },
  } as unknown as McpCatalogEntry
}

function makeOAuth(): McaOAuth {
  const authManager = {
    get: async () => null,
    set: async () => {},
    merge: async () => {},
    revoke: async () => {},
  }
  const secretsManager = {
    mca: () => undefined,
  }
  const db = {
    collection: () => ({
      findOne: async () => null,
      findOneAndDelete: async () => null,
      insertOne: async () => null,
    }),
  }
  return new McaOAuth(db as any, authManager as any, secretsManager as any, db.collection() as any)
}

describe("getAuthStatus — mensaje de setup de admin", () => {
  it.if(!isCloudEdition())("nombra la app y sus claves y manda a Setup, en inglés", async () => {
    const result = await makeOAuth().getAuthStatus("user_1", "app_1", oauth2Mca())

    expect(result.status).toBe("needs_system_setup")
    expect(result.message).toBe(
      "Gmail needs an admin to set it up first: open Setup, then Apps (missing: CLIENT_ID, CLIENT_SECRET).",
    )
    expect(result.message).not.toContain("Requiere")
    expect(result.message).not.toContain(".secrets")
  })
})

describe("getAuthStatus — cloud admin setup message", () => {
  it.if(isCloudEdition())("on the cloud keeps the text of origin/dev and never names a server file", async () => {
    const result = await makeOAuth().getAuthStatus("user_1", "app_1", oauth2Mca())

    expect(result.status).toBe("needs_system_setup")
    expect(result.message).toBe("Requiere configuracion de admin: CLIENT_ID, CLIENT_SECRET")
  })
})
