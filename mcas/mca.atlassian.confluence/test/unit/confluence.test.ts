/**
 * Contract tests for mca.atlassian.confluence.
 *
 * Boundary: fetch to https://api.atlassian.com (accessible-resources + the
 * /ex/confluence/{cloudId} gateway, v2 and v1), mocked with native Response.
 * Covers the shared Atlassian layer (cloudId/site selection, error mapping),
 * the body policy, the version-bump semantics and one contract per tool family:
 * URL, method, query, body.
 *
 * NOT covered: anything that needs a live Atlassian account (see README).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"

const tools = await import("../../src/tools")
const lib = await import("../../src/lib")

const V2 = "https://api.atlassian.com/ex/confluence/cloud-1/wiki/api/v2"
const V1 = "https://api.atlassian.com/ex/confluence/cloud-1/wiki/rest/api"
const realFetch = globalThis.fetch
let requests: Array<{ url: string; init: RequestInit }> = []
let responseQueue: Array<() => Response> = []
const okJson = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers })
const empty = (status = 204) => () => new Response(null, { status })
const raw = (text: string, status: number, headers: Record<string, string> = {}) => () => new Response(text, { status, headers })

const SITE1 = { id: "cloud-1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:page:confluence", "write:page:confluence"] }
const SITE2 = { id: "cloud-2", url: "https://beta.atlassian.net", name: "beta", scopes: ["read:page:confluence"] }
const JIRA_ONLY = { id: "cloud-3", url: "https://jira.atlassian.net", name: "jira", scopes: ["read:jira-work"] }
const sites = (...s: unknown[]) => okJson(s)

beforeAll(() => {
  // biome-ignore lint/suspicious/noExplicitAny: fetch-compatible signature
  globalThis.fetch = (async (url: any, init: any) => {
    requests.push({ url: String(url), init: init ?? {} })
    const next = responseQueue.shift()
    if (!next) throw new Error(`response queue exhausted — test misconfigured (${String(url)})`)
    return next()
  }) as typeof fetch
})
beforeEach(() => lib.clearSiteCache())
afterEach(() => {
  requests = []
  responseQueue = []
})
afterAll(() => {
  globalThis.fetch = realFetch
})

// biome-ignore lint/suspicious/noExplicitAny: fake context with the used surface
function ctx(secrets: Record<string, string | undefined> = { ACCESS_TOKEN: "tok-1" }): any {
  return { execution: {}, getUserSecrets: async () => secrets }
}
/** Queue: accessible-resources (one site) then the API responses. */
function api(...responses: Array<() => Response>) {
  lib.clearSiteCache()
  responseQueue = [sites(SITE1), ...responses]
}
/** Last API call (skips accessible-resources). */
const call = () => requests[requests.length - 1]
const url = () => new URL(call().url)
const sent = () => JSON.parse(String(call().init.body))
const headers = () => call().init.headers as Record<string, string>
// biome-ignore lint/suspicious/noExplicitAny: handler typing
const run = (tool: any, args: Record<string, unknown>, c = ctx()) => tool.handler(args, c)
/** Calls to the product API only (no accessible-resources). */
const apiCalls = () => requests.filter((r) => !r.url.includes("accessible-resources"))

// =============================================================================
describe("URL building — one place, two API generations, never the site domain", () => {
  it("v2 and v1 bases", () => {
    expect(lib.apiBase("abc", "v2")).toBe("https://api.atlassian.com/ex/confluence/abc/wiki/api/v2")
    expect(lib.apiBase("abc", "v1")).toBe("https://api.atlassian.com/ex/confluence/abc/wiki/rest/api")
  })
  it("encodes the cloudId and repeats array params", () => {
    expect(lib.buildApiUrl("a/b", "v2", "/pages", { id: [1, 2], title: "x y", skip: undefined })).toBe(
      "https://api.atlassian.com/ex/confluence/a%2Fb/wiki/api/v2/pages?id=1&id=2&title=x+y",
    )
  })
  it("rejects a path without a leading slash", () => {
    expect(() => lib.buildApiUrl("c", "v2", "pages")).toThrow(/must start with/)
  })
})

describe("Atlassian shared layer — cloudId and site selection", () => {
  it("calls accessible-resources with the bearer token, then the gateway", async () => {
    api(okJson({ results: [] }))
    await run(tools.listSpaces, {})
    expect(requests[0].url).toBe("https://api.atlassian.com/oauth/token/accessible-resources")
    expect((requests[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok-1")
    expect(call().url.startsWith(`${V2}/spaces`)).toBe(true)
    expect(headers().Authorization).toBe("Bearer tok-1")
  })

  it("filters out sites without a Confluence scope (the endpoint also lists Jira sites)", async () => {
    responseQueue = [sites(SITE1, JIRA_ONLY), okJson({ results: [] })]
    await run(tools.listSpaces, {})
    expect(call().url).toContain("/ex/confluence/cloud-1/")
  })

  it("caches accessible-resources per token (second call = one request)", async () => {
    responseQueue = [sites(SITE1), okJson({ results: [] }), okJson({ results: [] })]
    await run(tools.listSpaces, {})
    await run(tools.listSpaces, {})
    expect(requests.filter((r) => r.url.includes("accessible-resources")).length).toBe(1)
  })

  it("several sites and none selected: explicit error listing them, no request to the product API", async () => {
    responseQueue = [sites(SITE1, SITE2)]
    await expect(run(tools.listSpaces, {})).rejects.toThrow(/Several Confluence sites.*acme.*cloud-1.*beta.*cloud-2/)
    expect(apiCalls().length).toBe(0)
  })

  it("explicit `site` (host, URL, name or cloudId) wins", async () => {
    for (const ref of ["beta.atlassian.net", "https://beta.atlassian.net/", "beta", "cloud-2"]) {
      lib.clearSiteCache()
      requests = []
      responseQueue = [sites(SITE1, SITE2), okJson({ results: [] })]
      await run(tools.listSpaces, { site: ref })
      expect(call().url).toContain("/ex/confluence/cloud-2/")
    }
  })

  it("pinned CONFLUENCE_SITE is used when no explicit site is given", async () => {
    responseQueue = [sites(SITE1, SITE2), okJson({ results: [] })]
    await run(tools.listSpaces, {}, ctx({ ACCESS_TOKEN: "tok-1", CONFLUENCE_SITE: "beta.atlassian.net" }))
    expect(call().url).toContain("/ex/confluence/cloud-2/")
  })

  it("unknown site: error lists accessible sites", async () => {
    responseQueue = [sites(SITE1, SITE2)]
    await expect(run(tools.listSpaces, { site: "nope" })).rejects.toThrow(/not accessible with this connection.*acme/)
  })

  it("no accessible site: NO_SITES", async () => {
    responseQueue = [sites(JIRA_ONLY)]
    await expect(run(tools.listSpaces, {})).rejects.toThrow(/NO_SITES/)
  })

  it("missing token: AUTH_REQUIRED before any request", async () => {
    await expect(run(tools.listSpaces, {}, ctx({}))).rejects.toThrow(/AUTH_REQUIRED/)
    expect(requests.length).toBe(0)
  })
})

describe("error mapping — never swallowed", () => {
  it("401: actionable re-auth message", async () => {
    api(raw('{"message":"Unauthorized"}', 401))
    const err = await run(tools.listSpaces, {}).catch((e: Error) => e)
    expect(err).toBeInstanceOf(lib.ConfluenceApiError)
    expect(err.status).toBe(401)
    expect(err.message).toMatch(/Reconnect your Atlassian account/)
    expect(err.message).toMatch(/Unauthorized/)
  })

  it("403: names the missing scope from WWW-Authenticate", async () => {
    api(raw('{"message":"Forbidden"}', 403, { "www-authenticate": 'Bearer realm="x", scope="write:page:confluence"' }))
    const err = await run(tools.createPage, { spaceId: "1", title: "t", body: "<p>x</p>" }).catch((e: Error) => e)
    expect(err.status).toBe(403)
    expect(err.message).toMatch(/Missing OAuth scope named by Atlassian: write:page:confluence/)
  })

  it("403 without a named scope says so honestly", async () => {
    api(raw('{"message":"nope"}', 403))
    const err = await run(tools.listSpaces, {}).catch((e: Error) => e)
    expect(err.message).toMatch(/Atlassian did not name one/)
  })

  it("429: surfaces Retry-After and does not retry", async () => {
    api(raw('{"message":"slow down"}', 429, { "retry-after": "42" }))
    const err = await run(tools.listSpaces, {}).catch((e: Error) => e)
    expect(err.status).toBe(429)
    expect(err.retryAfter).toBe("42")
    expect(err.message).toMatch(/Retry-After: 42 seconds/)
    expect(apiCalls().length).toBe(1)
  })

  it("409: explained as version/title conflict", async () => {
    api(raw('{"errors":[{"status":409,"code":"CONFLICT","title":"A page with this title already exists","detail":null}]}', 409))
    const err = await run(tools.createPage, { spaceId: "1", title: "t", body: "<p>x</p>" }).catch((e: Error) => e)
    expect(err.status).toBe(409)
    expect(err.message).toMatch(/stale version number/)
    expect(err.message).toMatch(/A page with this title already exists/)
  })

  it("v2 error body {errors:[{title,detail}]} is returned verbatim", async () => {
    api(raw('{"errors":[{"status":400,"code":"INVALID_REQUEST_PARAMETER","title":"Invalid parameter","detail":"body is required"}]}', 400))
    const err = await run(tools.listSpaces, {}).catch((e: Error) => e)
    expect(err.message).toMatch(/Invalid parameter: body is required/)
    expect(err.errorMessages).toEqual(["Invalid parameter: body is required"])
  })

  it("non-JSON body (HTML gateway page) is kept raw", async () => {
    api(raw("<html>Bad gateway</html>", 502))
    const err = await run(tools.listSpaces, {}).catch((e: Error) => e)
    expect(err.message).toMatch(/Confluence API error 502.*Bad gateway/)
  })

  it("network failure propagates", async () => {
    responseQueue = [sites(SITE1), () => Promise.reject(new Error("socket hang up")) as unknown as Response]
    await expect(run(tools.listSpaces, {})).rejects.toThrow(/socket hang up/)
  })

  it("empty 2xx becomes an explicit success marker", async () => {
    api(empty(204))
    expect(await run(tools.deleteFooterComment, { id: "5" })).toEqual({ success: true, status: 204 })
  })
})

describe("pagination — nextCursor lifted from _links.next, never invented", () => {
  it("adds nextCursor next to the untouched body", async () => {
    api(okJson({ results: [{ id: "1" }], _links: { next: "/wiki/api/v2/spaces?cursor=abc%3D&limit=1" } }))
    const out = await run(tools.listSpaces, { limit: 1 })
    expect(out.nextCursor).toBe("abc=")
    expect(out.results).toEqual([{ id: "1" }])
    expect(out._links.next).toContain("cursor=")
  })
  it("last page has no nextCursor", async () => {
    api(okJson({ results: [], _links: {} }))
    expect("nextCursor" in (await run(tools.listSpaces, {}))).toBe(false)
  })
  it("cursor is passed back as a query param", async () => {
    api(okJson({ results: [] }))
    await run(tools.listSpaces, { cursor: "abc=", limit: 5 })
    expect(url().searchParams.get("cursor")).toBe("abc=")
    expect(url().searchParams.get("limit")).toBe("5")
  })
})

// =============================================================================
describe("body policy — no Markdown, explicit format", () => {
  it("storage is the default and is sent verbatim", () => {
    expect(lib.buildBody("<p>Hi</p>", undefined)).toEqual({ representation: "storage", value: "<p>Hi</p>" })
  })
  it("a tagless string (Markdown / plain text) is rejected with the fix", () => {
    expect(() => lib.buildBody("# Title\n\n**bold**", undefined)).toThrow(/Markdown is NOT converted.*"plain"/s)
  })
  it("plain is escaped, blank line = paragraph, newline = <br/>", () => {
    expect(lib.buildBody("a & b\nline2\n\nsecond <x>", "plain")).toEqual({
      representation: "storage",
      value: "<p>a &amp; b<br/>line2</p><p>second &lt;x&gt;</p>",
    })
  })
  it("plain leaves Markdown literal (no interpretation)", () => {
    expect(lib.buildBody("**x**", "plain").value).toBe("<p>**x**</p>")
  })
  it("ADF object or JSON string, sent as a JSON string", () => {
    const doc = { type: "doc", version: 1, content: [{ type: "paragraph", content: [] }] }
    expect(lib.buildBody(doc, "atlas_doc_format")).toEqual({ representation: "atlas_doc_format", value: JSON.stringify(doc) })
    expect(lib.buildBody(JSON.stringify(doc), "atlas_doc_format").value).toBe(JSON.stringify(doc))
  })
  it("invalid ADF / invalid JSON / unknown formats are rejected", () => {
    expect(() => lib.buildBody({ type: "paragraph" }, "atlas_doc_format")).toThrow(/not an ADF document/)
    expect(() => lib.buildBody("not json", "atlas_doc_format")).toThrow(/not valid JSON/)
    expect(() => lib.buildBody("x", "markdown")).toThrow(/Markdown and legacy "wiki"/)
    expect(() => lib.buildBody("x", "wiki")).toThrow(/not supported/)
    expect(() => lib.buildBody({}, "storage")).toThrow(/must be a string/)
    expect(() => lib.buildBody("", "storage")).toThrow(/body is required/)
  })
  it("a rejected body sends no request", async () => {
    await expect(run(tools.createPage, { spaceId: "1", title: "t", body: "# md" })).rejects.toThrow(/no markup/)
    expect(requests.length).toBe(0)
  })
})

// =============================================================================
describe("spaces", () => {
  it("list-spaces: v2 /spaces with filters", async () => {
    api(okJson({ results: [] }))
    await run(tools.listSpaces, { keys: ["ENG", "HR"], type: "global", status: "current", sort: "-name", descriptionFormat: "plain" })
    expect(url().pathname).toBe("/ex/confluence/cloud-1/wiki/api/v2/spaces")
    expect(url().searchParams.getAll("keys")).toEqual(["ENG", "HR"])
    expect(url().searchParams.get("type")).toBe("global")
    expect(url().searchParams.get("sort")).toBe("-name")
    expect(url().searchParams.get("description-format")).toBe("plain")
  })
  it("get-space: by numeric id only", async () => {
    api(okJson({ id: "9" }))
    await run(tools.getSpace, { id: 9, includeLabels: true })
    expect(url().pathname.endsWith("/spaces/9")).toBe(true)
    expect(url().searchParams.get("include-labels")).toBe("true")
    await expect(run(tools.getSpace, { id: "ENG" })).rejects.toThrow(/numeric id/)
  })
  it("get-space-by-key: filter ?keys= and exact key match", async () => {
    api(okJson({ results: [{ id: "9", key: "ENG" }] }))
    expect(await run(tools.getSpaceByKey, { key: "ENG" })).toEqual({ id: "9", key: "ENG" })
    expect(url().searchParams.getAll("keys")).toEqual(["ENG"])
  })
  it("get-space-by-key: unknown key is an explicit not-found, never another space", async () => {
    api(okJson({ results: [{ id: "10", key: "OTHER" }] }))
    await expect(run(tools.getSpaceByKey, { key: "ENG" })).rejects.toThrow(/Space with key "ENG" not found/)
    api(okJson({ results: [] }))
    await expect(run(tools.getSpaceByKey, { key: "ENG" })).rejects.toThrow(/not found/)
  })
  it("list-space-pages / list-space-blogposts", async () => {
    api(okJson({ results: [] }))
    await run(tools.listSpacePages, { id: "9", depth: "root", status: ["current", "archived"], bodyFormat: "storage", title: "Home" })
    expect(url().pathname.endsWith("/spaces/9/pages")).toBe(true)
    expect(url().searchParams.get("depth")).toBe("root")
    expect(url().searchParams.getAll("status")).toEqual(["current", "archived"])
    expect(url().searchParams.get("body-format")).toBe("storage")
    api(okJson({ results: [] }))
    await run(tools.listSpaceBlogposts, { id: "9", sort: "-created-date" })
    expect(url().pathname.endsWith("/spaces/9/blogposts")).toBe(true)
    expect(url().searchParams.get("sort")).toBe("-created-date")
  })
})

// =============================================================================
describe("pages", () => {
  it("list-pages: multi-valued ids and space-id", async () => {
    api(okJson({ results: [] }))
    await run(tools.listPages, { ids: ["1", "2"], spaceIds: ["9"], title: "Home", sort: "title" })
    expect(url().searchParams.getAll("id")).toEqual(["1", "2"])
    expect(url().searchParams.getAll("space-id")).toEqual(["9"])
    expect(url().searchParams.get("title")).toBe("Home")
  })

  it("get-page: body only when bodyFormat is asked, other flags mapped", async () => {
    api(okJson({ id: "1", version: { number: 3 } }))
    await run(tools.getPage, { id: "1", bodyFormat: "storage", includeLabels: true, getDraft: true, version: 2, status: ["current", "trashed"] })
    expect(url().pathname.endsWith("/pages/1")).toBe(true)
    expect(url().searchParams.get("body-format")).toBe("storage")
    expect(url().searchParams.get("include-labels")).toBe("true")
    expect(url().searchParams.get("get-draft")).toBe("true")
    expect(url().searchParams.get("version")).toBe("2")
    expect(url().searchParams.getAll("status")).toEqual(["current", "trashed"])
    api(okJson({ id: "1" }))
    await run(tools.getPage, { id: "1" })
    expect(url().searchParams.has("body-format")).toBe(false)
  })

  it("create-page with spaceId: POST /pages, status current, storage body", async () => {
    api(okJson({ id: "55", version: { number: 1 } }))
    await run(tools.createPage, { spaceId: "9", title: "Runbook", body: "<p>x</p>", parentId: "7", private: true })
    expect(call().init.method).toBe("POST")
    expect(url().pathname.endsWith("/wiki/api/v2/pages")).toBe(true)
    expect(url().searchParams.get("private")).toBe("true")
    expect(sent()).toEqual({ spaceId: "9", status: "current", title: "Runbook", parentId: "7", body: { representation: "storage", value: "<p>x</p>" } })
    expect(headers()["Content-Type"]).toBe("application/json")
  })

  it("create-page with spaceKey: resolves the key first (v2 /spaces?keys=), then creates", async () => {
    api(okJson({ results: [{ id: "9", key: "ENG" }] }), okJson({ id: "55" }))
    await run(tools.createPage, { spaceKey: "ENG", title: "T", body: "line one", bodyFormat: "plain", status: "draft" })
    const [resolve, create] = apiCalls()
    expect(new URL(resolve.url).searchParams.getAll("keys")).toEqual(["ENG"])
    expect(JSON.parse(String(create.init.body))).toMatchObject({ spaceId: "9", status: "draft", body: { representation: "storage", value: "<p>line one</p>" } })
  })

  it("create-page: unknown space key fails before creating anything; spaceId+spaceKey is ambiguous", async () => {
    api(okJson({ results: [] }))
    await expect(run(tools.createPage, { spaceKey: "NOPE", title: "T", body: "<p>x</p>" })).rejects.toThrow(/not found/)
    expect(apiCalls().length).toBe(1)
    await expect(run(tools.createPage, { spaceId: "1", spaceKey: "X", title: "T", body: "<p>x</p>" })).rejects.toThrow(/not both/)
    await expect(run(tools.createPage, { title: "T", body: "<p>x</p>" })).rejects.toThrow(/spaceId or spaceKey is required/)
  })

  it("update-page: reads the live version and sends current+1 (the footgun)", async () => {
    api(
      okJson({ id: "1", title: "Old title", status: "current", version: { number: 4 } }),
      okJson({ id: "1", version: { number: 5 } }),
    )
    const out = await run(tools.updatePage, { id: "1", body: "<p>new</p>", versionMessage: "fix typo" })
    const [get, put] = apiCalls()
    expect(get.init.method ?? "GET").toBe("GET")
    expect(put.init.method).toBe("PUT")
    expect(new URL(put.url).pathname.endsWith("/pages/1")).toBe(true)
    expect(JSON.parse(String(put.init.body))).toEqual({
      id: "1",
      status: "current",
      title: "Old title", // title defaults to the current one: API requires it
      body: { representation: "storage", value: "<p>new</p>" },
      version: { number: 5, message: "fix typo" },
    })
    expect(out.versionBump).toEqual({ from: 4, to: 5 })
  })

  it("update-page: new title + ADF body", async () => {
    const doc = { type: "doc", version: 1, content: [] }
    api(okJson({ id: "1", title: "Old", status: "current", version: { number: 1 } }), okJson({ id: "1", version: { number: 2 } }))
    await run(tools.updatePage, { id: "1", title: "New", body: doc, bodyFormat: "atlas_doc_format" })
    expect(JSON.parse(String(call().init.body))).toMatchObject({ title: "New", body: { representation: "atlas_doc_format", value: JSON.stringify(doc) }, version: { number: 2 } })
  })

  it("update-page: title only → PUT /pages/{id}/title (no body overwritten)", async () => {
    api(okJson({ id: "1", title: "Old", status: "current", version: { number: 7 } }), okJson({ id: "1", version: { number: 8 } }))
    const out = await run(tools.updatePage, { id: "1", title: "Renamed" })
    expect(call().init.method).toBe("PUT")
    expect(url().pathname.endsWith("/pages/1/title")).toBe(true)
    expect(sent()).toEqual({ status: "current", title: "Renamed" })
    expect(out.versionBump).toEqual({ from: 7, to: 8 })
  })

  it("update-page: expectedVersion mismatch writes NOTHING and explains", async () => {
    api(okJson({ id: "1", title: "T", status: "current", version: { number: 9 } }))
    await expect(run(tools.updatePage, { id: "1", body: "<p>x</p>", expectedVersion: 8 })).rejects.toThrow(
      /expected page 1 to be at version 8, but it is at version 9.*Nothing was written/s,
    )
    expect(apiCalls().length).toBe(1) // only the GET
  })

  it("update-page: expectedVersion match goes through", async () => {
    api(okJson({ id: "1", title: "T", status: "current", version: { number: 9 } }), okJson({ id: "1", version: { number: 10 } }))
    await run(tools.updatePage, { id: "1", body: "<p>x</p>", expectedVersion: 9 })
    expect(JSON.parse(String(call().init.body)).version.number).toBe(10)
  })

  it("update-page: a 409 from Confluence (race) surfaces; trashed pages and empty updates are refused", async () => {
    api(okJson({ id: "1", title: "T", status: "current", version: { number: 1 } }), raw('{"errors":[{"title":"Version mismatch"}]}', 409))
    await expect(run(tools.updatePage, { id: "1", body: "<p>x</p>" })).rejects.toThrow(/409.*Version mismatch/s)
    api(okJson({ id: "1", title: "T", status: "trashed", version: { number: 1 } }))
    await expect(run(tools.updatePage, { id: "1", body: "<p>x</p>" })).rejects.toThrow(/status "trashed"/)
    await expect(run(tools.updatePage, { id: "1" })).rejects.toThrow(/Nothing to update/)
  })

  it("update-page: refuses to guess when the version cannot be read", async () => {
    api(okJson({ id: "1", title: "T", status: "current" }))
    await expect(run(tools.updatePage, { id: "1", body: "<p>x</p>" })).rejects.toThrow(/refusing to guess/)
    expect(apiCalls().length).toBe(1)
  })

  it("update-page: Markdown body rejected before ANY request (not even the version read)", async () => {
    await expect(run(tools.updatePage, { id: "1", body: "## md" })).rejects.toThrow(/no markup/)
    expect(requests.length).toBe(0)
  })

  it("delete-page: default = trash; purge/draft are explicit query flags", async () => {
    api(empty())
    expect(await run(tools.deletePage, { id: "1" })).toEqual({ success: true, status: 204 })
    expect(call().init.method).toBe("DELETE")
    expect(url().search).toBe("")
    api(empty())
    await run(tools.deletePage, { id: "1", purge: true })
    expect(url().searchParams.get("purge")).toBe("true")
    api(empty())
    await run(tools.deletePage, { id: "1", draft: true })
    expect(url().searchParams.get("draft")).toBe("true")
  })

  it("children / descendants / ancestors / versions", async () => {
    api(okJson({ results: [] }))
    await run(tools.listPageChildren, { id: "1", limit: 10, sort: "-title" })
    expect(url().pathname.endsWith("/pages/1/children")).toBe(true)
    api(okJson({ results: [] }))
    await run(tools.listPageDescendants, { id: "1", depth: 2 })
    expect(url().pathname.endsWith("/pages/1/descendants")).toBe(true)
    expect(url().searchParams.get("depth")).toBe("2")
    api(okJson({ results: [] }))
    await run(tools.listPageAncestors, { id: "1" })
    expect(url().pathname.endsWith("/pages/1/ancestors")).toBe(true)
    api(okJson({ results: [] }))
    await run(tools.listPageVersions, { id: "1", sort: "-modified-date" })
    expect(url().pathname.endsWith("/pages/1/versions")).toBe(true)
  })
})

// =============================================================================
describe("blogposts", () => {
  it("list-blogposts / get-blogpost", async () => {
    api(okJson({ results: [] }))
    await run(tools.listBlogposts, { spaceIds: ["9"], status: ["current"], title: "Release" })
    expect(url().pathname.endsWith("/wiki/api/v2/blogposts")).toBe(true)
    expect(url().searchParams.getAll("space-id")).toEqual(["9"])
    api(okJson({ id: "3" }))
    await run(tools.getBlogpost, { id: "3", bodyFormat: "atlas_doc_format" })
    expect(url().pathname.endsWith("/blogposts/3")).toBe(true)
    expect(url().searchParams.get("body-format")).toBe("atlas_doc_format")
  })

  it("create-blogpost", async () => {
    api(okJson({ id: "3" }))
    await run(tools.createBlogpost, { spaceId: "9", title: "Release 2.0", body: "<p>x</p>" })
    expect(call().init.method).toBe("POST")
    expect(url().pathname.endsWith("/blogposts")).toBe(true)
    expect(sent()).toEqual({ spaceId: "9", status: "current", title: "Release 2.0", body: { representation: "storage", value: "<p>x</p>" } })
  })

  it("update-blogpost: version bump + title default + OVERWRITE body", async () => {
    api(okJson({ id: "3", title: "Old", status: "current", version: { number: 2 } }), okJson({ id: "3", version: { number: 3 } }))
    const out = await run(tools.updateBlogpost, { id: "3", body: "<p>y</p>" })
    expect(call().init.method).toBe("PUT")
    expect(url().pathname.endsWith("/blogposts/3")).toBe(true)
    expect(sent()).toMatchObject({ id: "3", status: "current", title: "Old", version: { number: 3 } })
    expect(out.versionBump).toEqual({ from: 2, to: 3 })
  })

  it("update-blogpost: expectedVersion lock and required body", async () => {
    api(okJson({ id: "3", title: "Old", status: "current", version: { number: 2 } }))
    await expect(run(tools.updateBlogpost, { id: "3", body: "<p>y</p>", expectedVersion: 1 })).rejects.toThrow(/Version conflict/)
    await expect(run(tools.updateBlogpost, { id: "3" })).rejects.toThrow(/body is required/)
  })

  it("delete-blogpost: trash by default, purge explicit", async () => {
    api(empty())
    await run(tools.deleteBlogpost, { id: "3", purge: true })
    expect(call().init.method).toBe("DELETE")
    expect(url().pathname.endsWith("/blogposts/3")).toBe(true)
    expect(url().searchParams.get("purge")).toBe("true")
  })
})

// =============================================================================
describe("comments (all v2)", () => {
  it("list footer/inline comments of pages and blogposts", async () => {
    const cases: Array<[unknown, Record<string, unknown>, string]> = [
      [tools.listPageFooterComments, { id: "1" }, "/pages/1/footer-comments"],
      [tools.listPageInlineComments, { id: "1", resolutionStatus: ["open", "reopened"] }, "/pages/1/inline-comments"],
      [tools.listBlogpostFooterComments, { id: "2" }, "/blogposts/2/footer-comments"],
      [tools.listBlogpostInlineComments, { id: "2" }, "/blogposts/2/inline-comments"],
    ]
    for (const [tool, args, path] of cases) {
      api(okJson({ results: [] }))
      await run(tool, { ...args, bodyFormat: "storage", sort: "-created-date" })
      expect(url().pathname.endsWith(`/wiki/api/v2${path}`), path).toBe(true)
      expect(url().searchParams.get("body-format")).toBe("storage")
    }
    expect(url().searchParams.get("sort")).toBe("-created-date")
    api(okJson({ results: [] }))
    await run(tools.listPageInlineComments, { id: "1", resolutionStatus: ["open", "reopened"] })
    expect(url().searchParams.getAll("resolution-status")).toEqual(["open", "reopened"])
  })

  it("get comments and replies", async () => {
    api(okJson({ id: "5" }))
    await run(tools.getFooterComment, { id: "5", bodyFormat: "storage" })
    expect(url().pathname.endsWith("/footer-comments/5")).toBe(true)
    api(okJson({ id: "6" }))
    await run(tools.getInlineComment, { id: "6" })
    expect(url().pathname.endsWith("/inline-comments/6")).toBe(true)
    api(okJson({ results: [] }))
    await run(tools.listFooterCommentReplies, { id: "5" })
    expect(url().pathname.endsWith("/footer-comments/5/children")).toBe(true)
    api(okJson({ results: [] }))
    await run(tools.listInlineCommentReplies, { id: "6" })
    expect(url().pathname.endsWith("/inline-comments/6/children")).toBe(true)
  })

  it("create-footer-comment: exactly one target", async () => {
    api(okJson({ id: "7" }))
    await run(tools.createFooterComment, { pageId: "1", body: "<p>LGTM</p>" })
    expect(call().init.method).toBe("POST")
    expect(url().pathname.endsWith("/footer-comments")).toBe(true)
    expect(sent()).toEqual({ pageId: "1", body: { representation: "storage", value: "<p>LGTM</p>" } })
    api(okJson({ id: "8" }))
    await run(tools.createFooterComment, { parentCommentId: "7", body: "thanks", bodyFormat: "plain" })
    expect(sent()).toMatchObject({ parentCommentId: "7", body: { value: "<p>thanks</p>" } })
    api(okJson({ id: "9" }))
    await run(tools.createFooterComment, { attachmentId: "att12", body: "<p>x</p>" })
    expect(sent().attachmentId).toBe("att12")
    await expect(run(tools.createFooterComment, { body: "<p>x</p>" })).rejects.toThrow(/exactly one/)
    await expect(run(tools.createFooterComment, { pageId: "1", blogPostId: "2", body: "<p>x</p>" })).rejects.toThrow(/exactly one/)
  })

  it("create-inline-comment: text selection with defaults, or reply", async () => {
    api(okJson({ id: "7" }))
    await run(tools.createInlineComment, { pageId: "1", body: "<p>why?</p>", textSelection: "retention policy" })
    expect(url().pathname.endsWith("/inline-comments")).toBe(true)
    expect(sent()).toEqual({
      pageId: "1",
      body: { representation: "storage", value: "<p>why?</p>" },
      inlineCommentProperties: { textSelection: "retention policy", textSelectionMatchCount: 1, textSelectionMatchIndex: 0 },
    })
    api(okJson({ id: "8" }))
    await run(tools.createInlineComment, { blogPostId: "2", body: "<p>x</p>", textSelection: "a", textSelectionMatchCount: 3, textSelectionMatchIndex: 2 })
    expect(sent().inlineCommentProperties).toEqual({ textSelection: "a", textSelectionMatchCount: 3, textSelectionMatchIndex: 2 })
    api(okJson({ id: "9" }))
    await run(tools.createInlineComment, { parentCommentId: "7", body: "<p>reply</p>" })
    expect(sent().inlineCommentProperties).toBeUndefined()
    await expect(run(tools.createInlineComment, { pageId: "1", body: "<p>x</p>" })).rejects.toThrow(/textSelection is required/)
    await expect(run(tools.createInlineComment, { parentCommentId: "7", textSelection: "a", body: "<p>x</p>" })).rejects.toThrow(/no text selection/)
  })

  it("update-footer-comment: version bump", async () => {
    api(okJson({ id: "5", version: { number: 2 } }), okJson({ id: "5", version: { number: 3 } }))
    const out = await run(tools.updateFooterComment, { id: "5", body: "<p>edited</p>" })
    expect(call().init.method).toBe("PUT")
    expect(url().pathname.endsWith("/footer-comments/5")).toBe(true)
    expect(sent()).toEqual({ version: { number: 3 }, body: { representation: "storage", value: "<p>edited</p>" } })
    expect(out.versionBump).toEqual({ from: 2, to: 3 })
  })

  it("update-inline-comment: resolve only re-sends the current storage body", async () => {
    api(
      okJson({ id: "6", version: { number: 1 } }),
      okJson({ id: "6", body: { storage: { value: "<p>orig</p>" } } }),
      okJson({ id: "6", version: { number: 2 } }),
    )
    await run(tools.updateInlineComment, { id: "6", resolved: true })
    const calls = apiCalls()
    expect(new URL(calls[1].url).searchParams.get("body-format")).toBe("storage")
    expect(JSON.parse(String(calls[2].init.body))).toEqual({
      version: { number: 2 },
      body: { representation: "storage", value: "<p>orig</p>" },
      resolved: true,
    })
  })

  it("update-inline-comment: new body + reopen; refuses empty update", async () => {
    api(okJson({ id: "6", version: { number: 4 } }), okJson({ id: "6", version: { number: 5 } }))
    await run(tools.updateInlineComment, { id: "6", body: "<p>n</p>", resolved: false })
    expect(sent()).toMatchObject({ version: { number: 5 }, resolved: false, body: { value: "<p>n</p>" } })
    await expect(run(tools.updateInlineComment, { id: "6" })).rejects.toThrow(/Nothing to update/)
  })

  it("delete footer / inline comments", async () => {
    api(empty())
    await run(tools.deleteFooterComment, { id: "5" })
    expect(call().init.method).toBe("DELETE")
    expect(url().pathname.endsWith("/footer-comments/5")).toBe(true)
    api(empty())
    await run(tools.deleteInlineComment, { id: "6" })
    expect(url().pathname.endsWith("/inline-comments/6")).toBe(true)
  })
})

// =============================================================================
describe("labels — v2 read, v1 write", () => {
  it("list-page-labels / list-blogpost-labels (v2)", async () => {
    api(okJson({ results: [] }))
    await run(tools.listPageLabels, { id: "1", prefix: "global" })
    expect(url().pathname).toBe("/ex/confluence/cloud-1/wiki/api/v2/pages/1/labels")
    expect(url().searchParams.get("prefix")).toBe("global")
    api(okJson({ results: [] }))
    await run(tools.listBlogpostLabels, { id: "2" })
    expect(url().pathname.endsWith("/wiki/api/v2/blogposts/2/labels")).toBe(true)
  })

  it("add-labels: v1 POST with global-prefixed label objects", async () => {
    api(okJson({ results: [{ prefix: "global", name: "runbook", id: "1" }] }))
    await run(tools.addLabels, { id: "1", labels: ["runbook", "q4"] })
    expect(call().init.method).toBe("POST")
    expect(call().url).toBe(`${V1}/content/1/label`)
    expect(sent()).toEqual([
      { prefix: "global", name: "runbook" },
      { prefix: "global", name: "q4" },
    ])
  })

  it("add-labels: whitespace and empty lists rejected before the request", async () => {
    await expect(run(tools.addLabels, { id: "1", labels: ["two words"] })).rejects.toThrow(/whitespace/)
    await expect(run(tools.addLabels, { id: "1", labels: [] })).rejects.toThrow(/must not be empty/)
    expect(requests.length).toBe(0)
  })

  it("remove-label: v1 DELETE with the name as a query param (works with '/')", async () => {
    api(okJson({ results: [] }))
    await run(tools.removeLabel, { id: "1", name: "team/alpha" })
    expect(call().init.method).toBe("DELETE")
    expect(url().pathname).toBe("/ex/confluence/cloud-1/wiki/rest/api/content/1/label")
    expect(url().searchParams.get("name")).toBe("team/alpha")
  })
})

// =============================================================================
describe("attachments — v2 metadata/delete, v1 upload", () => {
  it("list attachments (global, page, blogpost) with filters", async () => {
    api(okJson({ results: [] }))
    await run(tools.listAttachments, { filename: "a.pdf", mediaType: "application/pdf", status: ["current"] })
    expect(url().pathname.endsWith("/wiki/api/v2/attachments")).toBe(true)
    expect(url().searchParams.get("filename")).toBe("a.pdf")
    expect(url().searchParams.get("mediaType")).toBe("application/pdf")
    api(okJson({ results: [] }))
    await run(tools.listPageAttachments, { id: "1" })
    expect(url().pathname.endsWith("/pages/1/attachments")).toBe(true)
    api(okJson({ results: [] }))
    await run(tools.listBlogpostAttachments, { id: "2" })
    expect(url().pathname.endsWith("/blogposts/2/attachments")).toBe(true)
  })

  it("get-attachment: string id", async () => {
    api(okJson({ id: "att99" }))
    await run(tools.getAttachment, { id: "att99", includeVersions: true })
    expect(url().pathname.endsWith("/wiki/api/v2/attachments/att99")).toBe(true)
    expect(url().searchParams.get("include-versions")).toBe("true")
  })

  it("upload-attachment: v1 multipart POST with X-Atlassian-Token: nocheck, no JSON content type", async () => {
    api(okJson({ results: [{ id: "att1" }] }))
    await run(tools.uploadAttachment, {
      id: "1",
      filename: "hello.txt",
      contentBase64: Buffer.from("hello world").toString("base64"),
      mimeType: "text/plain",
      comment: "first",
      minorEdit: true,
    })
    expect(call().init.method).toBe("POST")
    expect(call().url).toBe(`${V1}/content/1/child/attachment`)
    expect(headers()["X-Atlassian-Token"]).toBe("nocheck")
    expect(headers()["Content-Type"]).toBeUndefined()
    const form = call().init.body as FormData
    expect(form).toBeInstanceOf(FormData)
    const file = form.get("file") as File
    expect(file.name).toBe("hello.txt")
    expect(file.type.startsWith("text/plain")).toBe(true)
    expect(await file.text()).toBe("hello world")
    expect(form.get("comment")).toBe("first")
    expect(form.get("minorEdit")).toBe("true")
  })

  it("upload-attachment: mode create-or-update uses PUT; bad base64 / empty / bad mode rejected locally", async () => {
    api(okJson({ results: [] }))
    await run(tools.uploadAttachment, { id: "1", filename: "a.bin", contentBase64: Buffer.from("x").toString("base64"), mode: "create-or-update" })
    expect(call().init.method).toBe("PUT")
    await expect(run(tools.uploadAttachment, { id: "1", filename: "a", contentBase64: "!!!" })).rejects.toThrow(/not valid standard base64/)
    await expect(run(tools.uploadAttachment, { id: "1", filename: "a", contentBase64: "" })).rejects.toThrow(/required/)
    await expect(run(tools.uploadAttachment, { id: "1", filename: "a", contentBase64: "eA==", mode: "replace" })).rejects.toThrow(/mode must be/)
    expect(apiCalls().length).toBe(1)
  })

  it("delete-attachment: v2, accepts att-prefixed ids, purge explicit", async () => {
    api(empty())
    await run(tools.deleteAttachment, { id: "att123", purge: true })
    expect(call().init.method).toBe("DELETE")
    expect(url().pathname.endsWith("/wiki/api/v2/attachments/123")).toBe(true)
    expect(url().searchParams.get("purge")).toBe("true")
    await expect(run(tools.deleteAttachment, { id: "../x" })).rejects.toThrow(/not an attachment id/)
  })
})

// =============================================================================
describe("search-content (CQL, v1)", () => {
  it("GET /wiki/rest/api/search with cql, limit, cursor, excerpt, expand", async () => {
    api(okJson({ results: [], _links: { next: "/wiki/rest/api/search?cql=x&cursor=NEXT123&limit=2" } }))
    const out = await run(tools.searchContent, {
      cql: 'type = page AND space = ENG AND title ~ "runbook"',
      limit: 2,
      cursor: "C0",
      excerpt: "none",
      expand: ["content.space", "content.version"],
      includeArchivedSpaces: true,
    })
    expect(url().pathname).toBe("/ex/confluence/cloud-1/wiki/rest/api/search")
    expect(url().searchParams.get("cql")).toBe('type = page AND space = ENG AND title ~ "runbook"')
    expect(url().searchParams.get("limit")).toBe("2")
    expect(url().searchParams.get("cursor")).toBe("C0")
    expect(url().searchParams.get("excerpt")).toBe("none")
    expect(url().searchParams.get("expand")).toBe("content.space,content.version")
    expect(url().searchParams.get("includeArchivedSpaces")).toBe("true")
    expect(out.nextCursor).toBe("NEXT123")
  })

  it("invalid CQL: Confluence's own error text is surfaced verbatim, plus a valid example — never swallowed", async () => {
    api(
      raw(
        JSON.stringify({
          statusCode: 400,
          data: { authorized: false, valid: true, errors: [{ message: { key: "cql.error", translation: "Could not parse cql : space = " }, args: [] }], successful: false },
          message: "Error parsing cql: expecting a value after =",
          reason: "Bad Request",
        }),
        400,
      ),
    )
    const err = await run(tools.searchContent, { cql: "space =" }).catch((e: Error) => e)
    expect(err.message).toMatch(/Error parsing cql: expecting a value after =/)
    expect(err.message).toMatch(/Could not parse cql : space =/)
    expect(err.message).toMatch(/Your CQL was: space =/)
    expect(err.message).toMatch(/type = page AND space = ENG/)
  })

  it("non-400 errors from search pass through unchanged (403 names the scope)", async () => {
    api(raw('{"message":"Forbidden"}', 403, { "www-authenticate": 'Bearer scope="search:confluence"' }))
    const err = await run(tools.searchContent, { cql: "type = page" }).catch((e: Error) => e)
    expect(err.status).toBe(403)
    expect(err.message).toMatch(/search:confluence/)
  })

  it("the description documents CQL honestly (valid example, pitfalls, v1 note)", () => {
    const d = tools.searchContent.description
    expect(d).toMatch(/NOT SQL and NOT Jira JQL/)
    expect(d).toMatch(/type = page AND space = ENG/)
    expect(d).toMatch(/space.*KEY/)
    expect(d).toMatch(/v1/)
  })
})

// =============================================================================
describe("users (v1 + one v2 bulk)", () => {
  it("get-current-user: v1 /user/current", async () => {
    api(okJson({ accountId: "abc" }))
    await run(tools.getCurrentUser, {})
    expect(call().url).toBe(`${V1}/user/current`)
  })
  it("get-user: v1 /user?accountId=", async () => {
    api(okJson({ accountId: "abc" }))
    await run(tools.getUser, { accountId: "abc" })
    expect(url().pathname.endsWith("/wiki/rest/api/user")).toBe(true)
    expect(url().searchParams.get("accountId")).toBe("abc")
    await expect(run(tools.getUser, {})).rejects.toThrow(/accountId is required/)
  })
  it("get-users-bulk: v2 POST /users-bulk", async () => {
    api(okJson({ results: [] }))
    await run(tools.getUsersBulk, { accountIds: ["a", "b"] })
    expect(call().init.method).toBe("POST")
    expect(call().url).toBe(`${V2}/users-bulk`)
    expect(sent()).toEqual({ accountIds: ["a", "b"] })
  })
  it("search-users: v1 /search/user with user.fullname CQL, quotes escaped (no CQL injection)", async () => {
    api(okJson({ results: [] }))
    await run(tools.searchUsers, { query: 'ma"ria', limit: 5, start: 10 })
    expect(url().pathname.endsWith("/wiki/rest/api/search/user")).toBe(true)
    expect(url().searchParams.get("cql")).toBe('user.fullname ~ "ma\\"ria"')
    expect(url().searchParams.get("limit")).toBe("5")
    expect(url().searchParams.get("start")).toBe("10")
  })
})

// =============================================================================
describe("health check", () => {
  // biome-ignore lint/suspicious/noExplicitAny: builder output shape
  const health = async (c: any): Promise<any> => tools.healthCheck.handler({}, c)
  const codes = (r: { issues?: Array<{ code: string; message: string }> }) => (r.issues ?? []).map((i) => i.code)

  it("AUTH_REQUIRED without a token", async () => {
    const r = await health(ctx({}))
    expect(codes(r)).toEqual(["AUTH_REQUIRED"])
  })
  it("OK: probes v1 /user/current on the only site", async () => {
    api(okJson({ accountId: "a" }))
    const r = await health(ctx())
    expect(codes(r)).toEqual([])
    expect(call().url).toBe(`${V1}/user/current`)
  })
  it("AUTH_INVALID on 401", async () => {
    api(raw("{}", 401))
    const r = await health(ctx())
    expect(codes(r)).toEqual(["AUTH_INVALID"])
    expect(r.issues[0].message).toMatch(/^AUTH_INVALID/)
  })
  it("NO_SITES when only Jira sites are reachable", async () => {
    responseQueue = [sites(JIRA_ONLY)]
    const r = await health(ctx())
    expect(codes(r)).toEqual(["USER_CONFIG_MISSING"])
    expect(r.issues[0].message).toMatch(/NO_SITES/)
  })
  it("RATE_LIMITED on 429; bad pinned site is CONFIG_INVALID", async () => {
    api(raw("{}", 429, { "retry-after": "3" }))
    expect(codes(await health(ctx()))).toEqual(["RATE_LIMITED"])
    responseQueue = [sites(SITE1)]
    lib.clearSiteCache()
    expect(codes(await health(ctx({ ACCESS_TOKEN: "tok-1", CONFLUENCE_SITE: "nope.atlassian.net" })))).toEqual(["CONFIG_INVALID"])
  })
})

describe("argument hygiene", () => {
  it("ids must be numeric (no titles/keys/path traversal)", async () => {
    for (const bad of ["../1", "ENG", "1/2", "1?x=y", " "]) {
      await expect(run(tools.getPage, { id: bad })).rejects.toThrow(/id/)
    }
    expect(requests.length).toBe(0)
  })
  it("numeric ids are accepted as numbers", async () => {
    api(okJson({ id: "1" }))
    await run(tools.getPage, { id: 123456 })
    expect(url().pathname.endsWith("/pages/123456")).toBe(true)
  })
})
