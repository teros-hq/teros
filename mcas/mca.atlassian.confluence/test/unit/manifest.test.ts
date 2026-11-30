/**
 * Manifest contract for mca.atlassian.confluence: validates against the platform's own Zod schema
 * (packages/shared) and pins the Atlassian OAuth block.
 */

import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const ROOT = resolve(import.meta.dir, "../..")
const manifest = JSON.parse(readFileSync(`${ROOT}/manifest.json`, "utf8"))

describe("manifest", () => {
  it("parses with the shared MCA manifest schema", async () => {
    const shared = await import("../../../../packages/shared/src/mca-manifest")
    const schema = (shared as Record<string, any>).MCAManifestRefinedSchema
    expect(schema, "MCAManifestRefinedSchema export").toBeDefined()
    const parsed = schema.safeParse(manifest)
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true)
  })

  it("is an oauth2 app against Atlassian with refresh tokens and no PKCE", () => {
    const a = manifest.layers.auth
    expect(a.type).toBe("oauth2")
    expect(a.authorizeUrl).toBe("https://auth.atlassian.com/authorize")
    expect(a.tokenUrl).toBe("https://auth.atlassian.com/oauth/token")
    expect(a.pkce).toBe(false)
    expect(a.systemSecrets).toEqual(["CLIENT_ID", "CLIENT_SECRET"])
    expect(a.userSecrets).toEqual(["ACCESS_TOKEN", "REFRESH_TOKEN"])
    expect(a.scopes).toContain("offline_access")
  })

  it("requests the Confluence scopes the tools need (v2 granular + v1 classic) and no Jira scope", () => {
    const scopes: string[] = manifest.layers.auth.scopes
    for (const s of ["read:page:confluence", "write:page:confluence", "delete:page:confluence", "read:space:confluence", "read:comment:confluence", "write:comment:confluence", "delete:comment:confluence", "read:attachment:confluence", "delete:attachment:confluence", "search:confluence", "write:confluence-content", "write:confluence-file", "read:confluence-user"]) {
      expect(scopes, s).toContain(s)
    }
    expect(scopes.filter((s) => s.includes("jira"))).toEqual([])
  })

  it("pins the site with CONFLUENCE_SITE (not JIRA_SITE)", () => {
    expect(manifest.layers.auth.extraFields.map((f: { name: string }) => f.name)).toEqual(["CONFLUENCE_SITE"])
  })

  it("is multi-instance, user role, atlassian category (vendor family section like google/microsoft)", () => {
    expect(manifest.category).toBe("atlassian")
    expect(manifest.availability.multi).toBe(true)
    expect(manifest.availability.role).toBe("user")
  })
})
