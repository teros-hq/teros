/** Manifest contract for mca.atlassian.bitbucket: the platform's own Zod schema + the Bitbucket OAuth block. */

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

  it("is oauth2 against Bitbucket's own consumer endpoints — not the Atlassian gateway, not github-app", () => {
    const a = manifest.layers.auth
    expect(a.type).toBe("oauth2")
    expect(a.provider).toBe("bitbucket")
    expect(a.authorizeUrl).toBe("https://bitbucket.org/site/oauth2/authorize")
    expect(a.tokenUrl).toBe("https://bitbucket.org/site/oauth2/access_token")
    expect(JSON.stringify(manifest.layers)).not.toMatch(/auth\.atlassian\.com|api\.atlassian\.com|cloudId/)
    expect(a.systemSecrets).toEqual(["CLIENT_ID", "CLIENT_SECRET"])
    expect(a.userSecrets).toEqual(["ACCESS_TOKEN", "REFRESH_TOKEN"])
    expect(a.pkce).toBe(false)
  })

  it("requests scopes for every tool family, including write and pipelines", () => {
    expect(manifest.layers.auth.scopes).toEqual(
      expect.arrayContaining(["repository:write", "repository:admin", "pullrequest:write", "pipeline:write"]),
    )
  })

  it("offers an optional default-workspace field (the cloudId-less 'site')", () => {
    const f = manifest.layers.auth.extraFields.find((x: any) => x.name === "BITBUCKET_WORKSPACE")
    expect(f).toBeDefined()
    expect(f.required).toBe(false)
  })

  it("is multi-instance, user role, atlassian category (vendor family section like google/microsoft)", () => {
    expect(manifest.category).toBe("atlassian")
    expect(manifest.availability.multi).toBe(true)
    expect(manifest.availability.role).toBe("user")
  })
})
