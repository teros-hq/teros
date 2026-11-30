import { describe, expect, it } from "bun:test"
import { isCloudEdition } from "@teros/shared"
import { renderOAuthResultPage } from "../../src/lib/oauth-result-page"

describe("OAuth return page footer", () => {
  it("names only Teros on a self-hosted install", () => {
    if (isCloudEdition()) return
    const { html } = renderOAuthResultPage({
      title: "Connected",
      success: true,
      heading: "Connected",
      lead: "You can close this window.",
      returnUrl: "http://localhost:10002",
      staticBaseUrl: "http://localhost:10001/static",
      script: "",
    })
    expect(html).toContain('<p class="foot">Teros</p>')
    expect(html).not.toMatch(/private alpha/i)
  })
})
