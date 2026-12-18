import { describe, expect, it } from "bun:test"
import { pointCloudLinksAtThisInstall } from "../../src/lib/self-hosted-links"

const callback = '<a href="https://os.teros.ai">Open Teros</a>'

describe("links in OAuth callback pages", () => {
  it("self-hosted: the button opens this install", () => {
    const html = pointCloudLinksAtThisInstall(callback, "http://localhost:10002/", false)
    expect(html).toContain('href="http://localhost:10002"')
  })

  it("self-hosted without APP_URL or with a broken one: the page is left as it is", () => {
    expect(pointCloudLinksAtThisInstall(callback, undefined, false)).toBe(callback)
    expect(pointCloudLinksAtThisInstall(callback, "not a url", false)).toBe(callback)
  })

  it("cloud: byte-identical to origin/dev whatever APP_URL says", () => {
    expect(pointCloudLinksAtThisInstall(callback, "http://localhost:10002", true)).toBe(callback)
  })
})
