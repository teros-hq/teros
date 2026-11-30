import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { pointCloudLinksAtThisInstall } from "../../src/lib/self-hosted-links"

const welcome = readFileSync(join(import.meta.dir, "../../templates/emails/welcome.html"), "utf-8")

describe("links to the Teros cloud in mails sent by a self-hosted install", () => {
  it("self-hosted: the welcome mail button opens this install, not os.teros.ai", () => {
    const html = pointCloudLinksAtThisInstall(welcome, "http://localhost:10002/", false)
    expect(html).not.toContain("os.teros.ai")
    expect(html).toContain('href="http://localhost:10002"')
  })

  it("self-hosted without APP_URL or with a broken one: the mail is left as it is", () => {
    expect(pointCloudLinksAtThisInstall(welcome, undefined, false)).toBe(welcome)
    expect(pointCloudLinksAtThisInstall(welcome, "not a url", false)).toBe(welcome)
  })

  it("cloud: byte-identical to origin/dev whatever APP_URL says", () => {
    expect(pointCloudLinksAtThisInstall(welcome, "http://localhost:10002", true)).toBe(welcome)
  })
})
