/**
 * Contract tests for mca.atlassian.jira.
 *
 * Boundary: fetch to https://api.atlassian.com (accessible-resources + the
 * /ex/jira/{cloudId} gateway), mocked with native Response. Covers the shared
 * Atlassian layer (cloudId/site selection, error mapping, ADF policy) and one
 * contract per tool family: URL, method, query, body.
 *
 * NOT covered: anything that needs a live Atlassian account (see README).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test"

const tools = await import("../../src/tools")
const lib = await import("../../src/lib")

const GW = "https://api.atlassian.com/ex/jira/cloud-1"
const realFetch = globalThis.fetch
let requests: Array<{ url: string; init: RequestInit }> = []
let responseQueue: Array<() => Response> = []
const okJson = (body: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(body), { status, headers })
const empty = (status = 204) => () => new Response(null, { status })
const raw = (text: string, status: number, headers: Record<string, string> = {}) => () => new Response(text, { status, headers })

const SITE1 = { id: "cloud-1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:jira-work", "write:jira-work"] }
const SITE2 = { id: "cloud-2", url: "https://beta.atlassian.net", name: "beta", scopes: ["read:jira-work"] }
const CONFLUENCE_ONLY = { id: "cloud-3", url: "https://wiki.atlassian.net", name: "wiki", scopes: ["read:confluence-content.all"] }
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
  lib.clearSiteCache() // every api() call re-fetches accessible-resources
  responseQueue = [sites(SITE1), ...responses]
}
/** Last API call (skips accessible-resources). */
const call = () => requests[requests.length - 1]
const url = () => new URL(call().url)
const sent = () => JSON.parse(String(call().init.body))
const headers = () => call().init.headers as Record<string, string>
// biome-ignore lint/suspicious/noExplicitAny: handler typing
const run = (tool: any, args: Record<string, unknown>, c = ctx()) => tool.handler(args, c)

// =============================================================================
describe("URL building — one place, three namespaces, never the site domain", () => {
  it("REST v3, Agile and Software bases", () => {
    expect(lib.apiBase("abc", "rest")).toBe("https://api.atlassian.com/ex/jira/abc/rest/api/3")
    expect(lib.apiBase("abc", "agile")).toBe("https://api.atlassian.com/ex/jira/abc/rest/agile/1.0")
    expect(lib.apiBase("abc", "software")).toBe("https://api.atlassian.com/ex/jira/abc/rest/software/1.0")
  })

  it("buildApiUrl drops null/undefined, keeps 0/false, repeats arrays", () => {
    expect(lib.buildApiUrl("c", "rest", "/user/bulk", { accountId: ["a", "b"], startAt: 0, x: undefined, y: null, z: false })).toBe(
      "https://api.atlassian.com/ex/jira/c/rest/api/3/user/bulk?accountId=a&accountId=b&startAt=0&z=false",
    )
  })

  it("rejects a path without a leading slash and an empty cloudId", () => {
    expect(() => lib.buildApiUrl("c", "rest", "issue")).toThrow(/must start with/)
    expect(() => lib.apiBase("", "rest")).toThrow(/cloudId is required/)
  })

  it("requests carry the bearer token and use the gateway host, never the site domain", async () => {
    api(okJson({ accountId: "u1" }))
    await run(tools.getMyself, {})
    expect(requests[0].url).toBe("https://api.atlassian.com/oauth/token/accessible-resources")
    expect(requests[0].init.headers).toMatchObject({ Authorization: "Bearer tok-1" })
    expect(call().url).toBe(`${GW}/rest/api/3/myself`)
    expect(requests.some((r) => r.url.includes("acme.atlassian.net"))).toBe(false)
  })
})

// =============================================================================
describe("site selection (cloudId decision)", () => {
  it("single site: used without a site argument; list cached across calls", async () => {
    responseQueue = [sites(SITE1), okJson({}), okJson({})]
    await run(tools.getMyself, {})
    await run(tools.getMyself, {})
    expect(requests.filter((r) => r.url.includes("accessible-resources")).length).toBe(1)
    expect(requests.length).toBe(3)
  })

  it("several sites, no selection: explicit error listing them — never a guess", async () => {
    responseQueue = [sites(SITE1, SITE2)]
    await expect(run(tools.getMyself, {})).rejects.toThrow(/Several Jira sites.*acme.*cloud-1.*beta.*cloud-2.*`site`/s)
    expect(requests.length).toBe(1) // no API call was made
  })

  it("explicit site by host, URL, name or cloudId", async () => {
    for (const ref of ["beta.atlassian.net", "https://beta.atlassian.net/", "BETA", "cloud-2"]) {
      lib.clearSiteCache()
      requests = []
      responseQueue = [sites(SITE1, SITE2), okJson({})]
      await run(tools.getMyself, { site: ref })
      expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-2/")
    }
  })

  it("pinned JIRA_SITE is used; explicit argument overrides it", async () => {
    responseQueue = [sites(SITE1, SITE2), okJson({})]
    await run(tools.getMyself, {}, ctx({ ACCESS_TOKEN: "t", JIRA_SITE: "beta.atlassian.net" }))
    expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-2/")
    requests = []
    responseQueue = [okJson({})]
    await run(tools.getMyself, { site: "acme.atlassian.net" }, ctx({ ACCESS_TOKEN: "t", JIRA_SITE: "beta.atlassian.net" }))
    expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-1/")
  })

  it("unknown site: error naming the accessible sites", async () => {
    responseQueue = [sites(SITE1)]
    await expect(run(tools.getMyself, { site: "nope.atlassian.net" })).rejects.toThrow(/not accessible.*Accessible sites: acme/s)
  })

  it("NO_SITES when the account reaches nothing, and Confluence-only sites are filtered out", async () => {
    responseQueue = [sites()]
    await expect(run(tools.getMyself, {})).rejects.toThrow(/^NO_SITES/)
    lib.clearSiteCache()
    responseQueue = [sites(CONFLUENCE_ONLY)]
    await expect(run(tools.getMyself, {})).rejects.toThrow(/^NO_SITES/)
  })

  it("site caches are per token (two users in one container never share)", async () => {
    responseQueue = [sites(SITE1), okJson({}), sites(SITE2), okJson({})]
    await run(tools.getMyself, {}, ctx({ ACCESS_TOKEN: "user-a" }))
    expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-1/")
    await run(tools.getMyself, {}, ctx({ ACCESS_TOKEN: "user-b" }))
    expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-2/")
  })

  it("missing token: AUTH_REQUIRED and no network call", async () => {
    await expect(run(tools.getMyself, {}, ctx({}))).rejects.toThrow(/^AUTH_REQUIRED/)
    expect(requests.length).toBe(0)
  })
})

// =============================================================================
describe("error mapping", () => {
  it("401: actionable re-auth message (status in text and on the error)", async () => {
    api(raw('{"code":401,"message":"Unauthorized"}', 401))
    const err = await run(tools.getMyself, {}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(lib.JiraApiError)
    expect((err as InstanceType<typeof lib.JiraApiError>).status).toBe(401)
    expect((err as Error).message).toMatch(/\(401\).*Reconnect your Atlassian account/s)
    expect((err as Error).message).toContain("Unauthorized")
  })

  it("401 on accessible-resources is mapped the same way", async () => {
    responseQueue = [raw("{}", 401)]
    await expect(run(tools.getMyself, {})).rejects.toThrow(/\(401\).*Reconnect/s)
  })

  it("403: names the missing scope from WWW-Authenticate", async () => {
    api(raw('{"message":"Forbidden"}', 403, { "www-authenticate": 'Bearer error="insufficient_scope", scope="write:jira-work"' }))
    await expect(run(tools.getMyself, {})).rejects.toThrow(/Missing OAuth scope named by Atlassian: write:jira-work/)
  })

  it("403: names the scope when it is only in the body; says so when Atlassian names none", async () => {
    api(raw('{"message":"Forbidden. Scope: read:sprint:jira-software required"}', 403))
    await expect(run(tools.getMyself, {})).rejects.toThrow(/Missing OAuth scope named by Atlassian: read:sprint:jira-software/)
    lib.clearSiteCache()
    api(raw('{"errorMessages":["You do not have permission"],"errors":{}}', 403))
    const e = (await run(tools.getMyself, {}).catch((x: unknown) => x)) as Error
    expect(e.message).toMatch(/did not name one/)
    expect(e.message).toContain("You do not have permission")
  })

  it("429: surfaces Retry-After and does NOT retry", async () => {
    api(raw('{"message":"Rate limit exceeded"}', 429, { "retry-after": "37" }))
    const e = (await run(tools.getMyself, {}).catch((x: unknown) => x)) as InstanceType<typeof lib.JiraApiError>
    expect(e.message).toMatch(/429.*Retry-After: 37 seconds.*Not retried/s)
    expect(e.retryAfter).toBe("37")
    expect(requests.length).toBe(2) // accessible-resources + exactly one API attempt
  })

  it("400: errorMessages and per-field errors verbatim, never reduced to '400'", async () => {
    api(raw(JSON.stringify({ errorMessages: ["Issue type is required"], errors: { summary: "You must specify a summary of the issue.", customfield_10010: "Field is not on the screen" } }), 400))
    const e = (await run(tools.createIssue, { fields: { project: { key: "A" } } }).catch((x: unknown) => x)) as InstanceType<typeof lib.JiraApiError>
    expect(e.message).toContain("Issue type is required")
    expect(e.message).toContain("You must specify a summary of the issue.")
    expect(e.message).toContain("customfield_10010")
    expect(e.errorMessages).toEqual(["Issue type is required"])
    expect(e.fieldErrors.summary).toBe("You must specify a summary of the issue.")
  })

  it("JQL syntax error comes back verbatim from search", async () => {
    const msg = "Error in the JQL Query: The operator '=' is not supported by the field 'foo'. (line 1, character 5)"
    api(raw(JSON.stringify({ errorMessages: [msg], errors: {} }), 400))
    await expect(run(tools.searchIssues, { jql: "foo = bar" })).rejects.toThrow(msg)
  })

  it("404 and 5xx keep Atlassian's text; non-JSON error bodies are kept raw", async () => {
    api(raw('{"errorMessages":["Issue does not exist or you do not have permission to see it."],"errors":{}}', 404))
    await expect(run(tools.getIssue, { issueIdOrKey: "A-1" })).rejects.toThrow(/404.*Issue does not exist or you do not have permission/s)
    lib.clearSiteCache()
    api(raw("<html>Bad gateway</html>", 502))
    await expect(run(tools.getIssue, { issueIdOrKey: "A-1" })).rejects.toThrow(/502.*Bad gateway/s)
  })

  it("empty 2xx body becomes an explicit confirmation; a non-JSON 2xx body throws", async () => {
    api(empty(204))
    expect(await run(tools.deleteWorklog, { issueIdOrKey: "A-1", id: "5" })).toEqual({ success: true, status: 204 })
    lib.clearSiteCache()
    api(raw("<html>", 200))
    await expect(run(tools.getMyself, {})).rejects.toThrow(/non-JSON/)
  })

  it("network failures propagate (no swallowing catch)", async () => {
    responseQueue = [
      () => {
        throw new TypeError("fetch failed")
      },
    ]
    await expect(run(tools.getMyself, {})).rejects.toThrow("fetch failed")
  })
})

// =============================================================================
describe("ADF body policy", () => {
  it("string → ADF paragraphs / hard breaks; ADF object verbatim; anything else rejected", () => {
    expect(lib.textToAdf("a\nb\n\nc")).toEqual({
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }] },
        { type: "paragraph", content: [{ type: "text", text: "c" }] },
      ],
    })
    const doc = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: "u1" } }] }] }
    expect(lib.toAdf("x", doc)).toBe(doc)
    expect(() => lib.toAdf("body", 42)).toThrow(/body must be a plain string or an ADF document/)
    expect(() => lib.toAdf("body", { type: "paragraph" })).toThrow(/ADF document/)
    expect(() => lib.textToAdf("  \n\n ")).toThrow(/must not be empty/)
  })

  it("normalizeIssueFields only touches description/environment; null clears; customfield_* untouched", () => {
    const out = lib.normalizeIssueFields({ summary: "s", description: "d", environment: null, customfield_1: "plain" })
    expect(out.summary).toBe("s")
    expect((out.description as { type: string }).type).toBe("doc")
    expect(out.environment).toBeNull()
    expect(out.customfield_1).toBe("plain")
  })

  it("normalizeIssueUpdate converts comment add/edit bodies and description set", () => {
    const out = lib.normalizeIssueUpdate({ comment: [{ add: { body: "hi" } }], description: [{ set: "d" }], labels: [{ add: "x" }] }) as Record<string, any>
    expect(out.comment[0].add.body.type).toBe("doc")
    expect(out.description[0].set.type).toBe("doc")
    expect(out.labels).toEqual([{ add: "x" }])
    expect(() => lib.normalizeIssueUpdate({ labels: "x" })).toThrow(/array of operations/)
  })
})

// =============================================================================
describe("issues", () => {
  it("create-issue: POST /issue, ADF description, update normalised, updateHistory query", async () => {
    api(okJson({ id: "10", key: "A-1", self: "x" }, 201))
    const r = await run(tools.createIssue, {
      fields: { project: { key: "A" }, issuetype: { name: "Task" }, summary: "S", description: "line1\nline2" },
      update: { comment: [{ add: { body: "c" } }] },
      updateHistory: true,
    })
    expect(r.key).toBe("A-1")
    expect(call().init.method).toBe("POST")
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/api/3/issue")
    expect(url().searchParams.get("updateHistory")).toBe("true")
    const b = sent()
    expect(b.fields.project).toEqual({ key: "A" })
    expect(b.fields.description.type).toBe("doc")
    expect(b.update.comment[0].add.body.type).toBe("doc")
  })

  it("get-issue: fields/expand are comma-joined; issue key is path-encoded", async () => {
    api(okJson({ key: "A-1" }))
    await run(tools.getIssue, { issueIdOrKey: "A-1", fields: ["summary", "status"], expand: ["changelog"], fieldsByKeys: false })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/api/3/issue/A-1")
    expect(url().searchParams.get("fields")).toBe("summary,status")
    expect(url().searchParams.get("expand")).toBe("changelog")
    expect(url().searchParams.get("fieldsByKeys")).toBe("false")
  })

  it("update-issue: needs fields or update; 204 → success; fields and update both sent", async () => {
    await expect(run(tools.updateIssue, { issueIdOrKey: "A-1" })).rejects.toThrow(/Provide `fields` and\/or `update`/)
    api(empty(204))
    const r = await run(tools.updateIssue, { issueIdOrKey: "A-1", fields: { summary: "n", description: "d" }, update: { labels: [{ add: "x" }] }, notifyUsers: false })
    expect(r).toEqual({ success: true, status: 204 })
    expect(call().init.method).toBe("PUT")
    expect(url().searchParams.get("notifyUsers")).toBe("false")
    expect(sent().fields.description.type).toBe("doc")
    expect(sent().update.labels).toEqual([{ add: "x" }])
  })

  it("update-issue description explains fields vs update", () => {
    expect(tools.updateIssue.description).toMatch(/`fields` REPLACES.*`update` applies operations/s)
  })

  it("delete-issue: deleteSubtasks mandatory, sent as string, 204 handled", async () => {
    await expect(run(tools.deleteIssue, { issueIdOrKey: "A-1" })).rejects.toThrow(/deleteSubtasks is required/)
    api(empty(204))
    expect(await run(tools.deleteIssue, { issueIdOrKey: "A-1", deleteSubtasks: false })).toEqual({ success: true, status: 204 })
    expect(call().init.method).toBe("DELETE")
    expect(url().searchParams.get("deleteSubtasks")).toBe("false")
    expect(call().init.body).toBeUndefined()
    expect(tools.deleteIssue.description).toMatch(/IRREVERSIBLE/)
  })

  it("bulk-create: validates 1..50, normalises bodies, flags partial failure", async () => {
    await expect(run(tools.bulkCreateIssues, { issueUpdates: [] })).rejects.toThrow(/non-empty/)
    await expect(run(tools.bulkCreateIssues, { issueUpdates: Array.from({ length: 51 }, () => ({ fields: {} })) })).rejects.toThrow(/at most 50/)
    api(okJson({ issues: [{ key: "A-1" }], errors: [{ status: 400, failedElementNumber: 1, elementErrors: { errorMessages: [], errors: { summary: "required" } } }] }, 201))
    const r = await run(tools.bulkCreateIssues, { issueUpdates: [{ fields: { summary: "a", description: "d" } }, { fields: { summary: "" } }] })
    expect(url().pathname).toEndWith("/issue/bulk")
    expect(sent().issueUpdates[0].fields.description.type).toBe("doc")
    expect(r.warning).toMatch(/1 of 2 issues were NOT created/)
    expect(r.errors[0].elementErrors.errors.summary).toBe("required")
  })

  it("bulk-fetch: POST bulkfetch with ids, max 100", async () => {
    await expect(run(tools.bulkFetchIssues, { issueIdsOrKeys: Array.from({ length: 101 }, (_, i) => `A-${i}`) })).rejects.toThrow(/at most 100/)
    api(okJson({ issues: [], issueErrors: [] }))
    await run(tools.bulkFetchIssues, { issueIdsOrKeys: ["A-1", "A-2"], fields: ["summary"] })
    expect(url().pathname).toEndWith("/issue/bulkfetch")
    expect(sent()).toMatchObject({ issueIdsOrKeys: ["A-1", "A-2"], fields: ["summary"] })
  })

  it("assign-issue: accountId, default '-1', or unassign (null); exactly one", async () => {
    await expect(run(tools.assignIssue, { issueIdOrKey: "A-1" })).rejects.toThrow(/exactly one/)
    await expect(run(tools.assignIssue, { issueIdOrKey: "A-1", accountId: "u", unassign: true })).rejects.toThrow(/exactly one/)
    api(empty(204))
    await run(tools.assignIssue, { issueIdOrKey: "A-1", accountId: "u1" })
    expect(url().pathname).toEndWith("/issue/A-1/assignee")
    expect(call().init.method).toBe("PUT")
    expect(sent()).toEqual({ accountId: "u1" })
    api(empty(204))
    await run(tools.assignIssue, { issueIdOrKey: "A-1", unassign: true })
    expect(sent()).toEqual({ accountId: null })
  })

  it("get-transitions → do-transition: numeric id only, status names rejected", async () => {
    api(okJson({ transitions: [{ id: "31", name: "Done" }] }))
    await run(tools.getTransitions, { issueIdOrKey: "A-1", expand: "transitions.fields", includeUnavailableTransitions: true })
    expect(url().pathname).toEndWith("/issue/A-1/transitions")
    expect(url().searchParams.get("expand")).toBe("transitions.fields")
    expect(tools.getTransitions.description).toMatch(/WORKFLOW-SPECIFIC/)

    await expect(run(tools.doTransition, { issueIdOrKey: "A-1", transitionId: "Done" })).rejects.toThrow(/numeric id returned by get-transitions.*Status names are not accepted/s)
    api(empty(204))
    await run(tools.doTransition, { issueIdOrKey: "A-1", transitionId: "31", fields: { resolution: { name: "Done" } }, update: { comment: [{ add: { body: "closing" } }] } })
    expect(call().init.method).toBe("POST")
    expect(sent().transition).toEqual({ id: "31" })
    expect(sent().fields.resolution).toEqual({ name: "Done" })
    expect(sent().update.comment[0].add.body.type).toBe("doc")
  })

  it("edit/create metadata (v3 replacement of createmeta)", async () => {
    api(okJson({ fields: {} }))
    await run(tools.getEditMeta, { issueIdOrKey: "A-1" })
    expect(url().pathname).toEndWith("/issue/A-1/editmeta")
    api(okJson({ issueTypes: [] }))
    await run(tools.getCreateMetaIssueTypes, { projectIdOrKey: "A", maxResults: 10 })
    expect(url().pathname).toEndWith("/issue/createmeta/A/issuetypes")
    expect(url().searchParams.get("maxResults")).toBe("10")
    api(okJson({ fields: [] }))
    await run(tools.getCreateMetaFields, { projectIdOrKey: "A", issueTypeId: "10001" })
    expect(url().pathname).toEndWith("/issue/createmeta/A/issuetypes/10001")
    expect(tools.getCreateMetaFields.description).toMatch(/customfield_/)
  })

  it("changelog", async () => {
    api(okJson({ values: [] }))
    await run(tools.getIssueChangelog, { issueIdOrKey: "A-1", startAt: 5 })
    expect(url().pathname).toEndWith("/issue/A-1/changelog")
    expect(url().searchParams.get("startAt")).toBe("5")
  })

  it("watchers: add sends a BARE JSON STRING body, remove uses the query string", async () => {
    api(okJson({ watchCount: 1, watchers: [] }))
    await run(tools.listWatchers, { issueIdOrKey: "A-1" })
    expect(url().pathname).toEndWith("/issue/A-1/watchers")

    api(empty(204))
    await run(tools.addWatcher, { issueIdOrKey: "A-1", accountId: "u1" })
    expect(call().init.method).toBe("POST")
    expect(call().init.body).toBe('"u1"')
    expect(headers()["Content-Type"]).toBe("application/json")

    api(empty(204))
    await run(tools.removeWatcher, { issueIdOrKey: "A-1", accountId: "u1" })
    expect(call().init.method).toBe("DELETE")
    expect(url().searchParams.get("accountId")).toBe("u1")
    expect(call().init.body).toBeUndefined()
  })

  it("worklogs: list / add (ADF comment, either time form) / update / delete", async () => {
    api(okJson({ worklogs: [] }))
    await run(tools.listWorklogs, { issueIdOrKey: "A-1", startedAfter: 1700000000000 })
    expect(url().searchParams.get("startedAfter")).toBe("1700000000000")

    await expect(run(tools.addWorklog, { issueIdOrKey: "A-1" })).rejects.toThrow(/timeSpent/)
    await expect(run(tools.addWorklog, { issueIdOrKey: "A-1", timeSpent: "1h", timeSpentSeconds: 60 })).rejects.toThrow(/not both/)
    api(okJson({ id: "7" }, 201))
    await run(tools.addWorklog, { issueIdOrKey: "A-1", timeSpent: "2h 30m", comment: "did it", started: "2026-11-19T09:00:00.000+0000", adjustEstimate: "leave" })
    expect(call().init.method).toBe("POST")
    expect(url().searchParams.get("adjustEstimate")).toBe("leave")
    expect(sent().timeSpent).toBe("2h 30m")
    expect(sent().comment.type).toBe("doc")

    await expect(run(tools.updateWorklog, { issueIdOrKey: "A-1", id: "7" })).rejects.toThrow(/Nothing to update/)
    api(okJson({ id: "7" }))
    await run(tools.updateWorklog, { issueIdOrKey: "A-1", id: "7", timeSpentSeconds: 900 })
    expect(url().pathname).toEndWith("/issue/A-1/worklog/7")
    expect(call().init.method).toBe("PUT")
    expect(sent()).toEqual({ timeSpentSeconds: 900 })

    api(empty(204))
    await run(tools.deleteWorklog, { issueIdOrKey: "A-1", id: "7", adjustEstimate: "auto" })
    expect(call().init.method).toBe("DELETE")
    expect(url().searchParams.get("adjustEstimate")).toBe("auto")
  })
})

// =============================================================================
describe("search", () => {
  it("POST /search/jql with token pagination; returns Jira's body untouched (no invented total)", async () => {
    const page = { issues: [{ id: "1" }], nextPageToken: "tok-2", isLast: false }
    api(okJson(page))
    const r = await run(tools.searchIssues, { jql: "project = A ORDER BY updated DESC", maxResults: 25, fields: ["summary"], nextPageToken: "tok-1" })
    expect(call().init.method).toBe("POST")
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/api/3/search/jql")
    expect(sent()).toMatchObject({ jql: "project = A ORDER BY updated DESC", maxResults: 25, fields: ["summary"], nextPageToken: "tok-1" })
    expect(r).toEqual(page)
    expect("total" in r).toBe(false)
    expect(requests.length).toBe(2) // accessible-resources + ONE search: no auto-loop
  })

  it("description documents token pagination, valid JQL examples and the unbounded-query rule", () => {
    const d = tools.searchIssues.description
    expect(d).toMatch(/nextPageToken/)
    expect(d).toMatch(/NO total/)
    expect(d).toMatch(/project = PROJ AND status = "In Progress" ORDER BY updated DESC/)
    expect(d).toMatch(/assignee = currentUser\(\)/)
    expect(d).toMatch(/UNBOUNDED/)
  })

  it("count-issues (approximate) and validate-jql", async () => {
    api(okJson({ count: 42 }))
    await run(tools.countIssues, { jql: "project = A" })
    expect(url().pathname).toEndWith("/search/approximate-count")
    expect(sent()).toEqual({ jql: "project = A" })
    expect(tools.countIssues.description).toMatch(/APPROXIMATE/)

    api(okJson({ queries: [{ query: "x", errors: ["Error in the JQL Query"] }] }))
    const r = await run(tools.validateJql, { queries: ["x ="] })
    expect(url().pathname).toEndWith("/jql/parse")
    expect(url().searchParams.get("validation")).toBe("strict")
    expect(sent()).toEqual({ queries: ["x ="] })
    expect(r.queries[0].errors[0]).toBe("Error in the JQL Query")
  })
})

// =============================================================================
describe("projects", () => {
  it("list-projects uses project/search with filters; arrays repeat", async () => {
    api(okJson({ values: [] }))
    await run(tools.listProjects, { query: "pay", keys: ["A", "B"], typeKey: "software", status: ["live"], startAt: 0, maxResults: 20 })
    expect(url().pathname).toEndWith("/project/search")
    expect(url().searchParams.getAll("keys")).toEqual(["A", "B"])
    expect(url().searchParams.get("startAt")).toBe("0")
  })

  it("project read endpoints", async () => {
    for (const [tool, args, suffix] of [
      [tools.getProject, { projectIdOrKey: "A" }, "/project/A"],
      [tools.getProjectStatuses, { projectIdOrKey: "A" }, "/project/A/statuses"],
      [tools.listProjectRoles, { projectIdOrKey: "A" }, "/project/A/role"],
      [tools.getProjectRole, { projectIdOrKey: "A", id: 10002 }, "/project/A/role/10002"],
      [tools.listProjectVersions, { projectIdOrKey: "A", status: "released" }, "/project/A/version"],
      [tools.listProjectComponents, { projectIdOrKey: "A" }, "/project/A/component"],
      [tools.getVersion, { id: "5" }, "/version/5"],
      [tools.getComponent, { id: "6" }, "/component/6"],
    ] as const) {
      api(okJson({}))
      await run(tool, args)
      expect(url().pathname).toEndWith(suffix)
    }
  })

  it("issue types per project use /issuetype/project?projectId", async () => {
    api(okJson([]))
    await run(tools.getProjectIssueTypes, { projectId: 10000 })
    expect(url().pathname).toEndWith("/issuetype/project")
    expect(url().searchParams.get("projectId")).toBe("10000")
  })

  it("versions CRUD: create / update (+moveUnfixedIssuesTo) / delete via removeAndSwap", async () => {
    api(okJson({ id: "5" }, 201))
    await run(tools.createVersion, { projectId: 10000, name: "1.0", releaseDate: "2026-12-01" })
    expect(call().init.method).toBe("POST")
    expect(url().pathname).toEndWith("/version")
    expect(sent()).toEqual({ name: "1.0", releaseDate: "2026-12-01", projectId: 10000 })

    await expect(run(tools.updateVersion, { id: "5" })).rejects.toThrow(/Nothing to update/)
    api(okJson({ id: "5" }))
    await run(tools.updateVersion, { id: "5", released: true, moveUnfixedIssuesTo: "6" })
    expect(call().init.method).toBe("PUT")
    expect(sent()).toEqual({ released: true, moveUnfixedIssuesTo: "6" })

    api(empty(204))
    await run(tools.deleteVersion, { id: "5", moveFixIssuesTo: 6 })
    expect(call().init.method).toBe("POST")
    expect(url().pathname).toEndWith("/version/5/removeAndSwap")
    expect(sent().moveFixIssuesTo).toBe(6)
  })

  it("components CRUD", async () => {
    api(okJson({ id: "6" }, 201))
    await run(tools.createComponent, { project: "A", name: "API", leadAccountId: "u1", assigneeType: "COMPONENT_LEAD" })
    expect(sent()).toEqual({ name: "API", leadAccountId: "u1", assigneeType: "COMPONENT_LEAD", project: "A" })
    await expect(run(tools.updateComponent, { id: "6" })).rejects.toThrow(/Nothing to update/)
    api(okJson({}))
    await run(tools.updateComponent, { id: "6", name: "API2" })
    expect(call().init.method).toBe("PUT")
    api(empty(204))
    await run(tools.deleteComponent, { id: "6", moveIssuesTo: "7" })
    expect(call().init.method).toBe("DELETE")
    expect(url().searchParams.get("moveIssuesTo")).toBe("7")
  })
})

// =============================================================================
describe("users and groups", () => {
  it("get-myself / get-user (accountId only, no email path)", async () => {
    api(okJson({ accountId: "me" }))
    await run(tools.getMyself, {})
    expect(url().pathname).toEndWith("/myself")
    api(okJson({ accountId: "u1" }))
    await run(tools.getUser, { accountId: "u1" })
    expect(url().pathname).toEndWith("/user")
    expect(url().searchParams.get("accountId")).toBe("u1")
    expect(tools.getUser.description).toMatch(/NO lookup by email/)
    expect(tools.getUser.description).toMatch(/GDPR/)
    expect(Object.keys(tools.getUser.parameters.properties)).not.toContain("email")
  })

  it("search-users: normal search passes through", async () => {
    api(okJson([{ accountId: "u1", displayName: "Maria" }]))
    const r = await run(tools.searchUsers, { query: "mar", maxResults: 5 })
    expect(url().pathname).toEndWith("/user/search")
    expect(url().searchParams.get("query")).toBe("mar")
    expect(r[0].accountId).toBe("u1")
  })

  it("search-users: an email query with empty result FAILS honestly (GDPR), not 'no user'", async () => {
    api(okJson([]))
    await expect(run(tools.searchUsers, { query: "maria@acme.com" })).rejects.toThrow(/does NOT prove the user does not exist.*GDPR/s)
    api(okJson([]))
    expect(await run(tools.searchUsers, { query: "nobody" })).toEqual([]) // plain name: empty is a real answer
  })

  it("bulk-get-users repeats accountId; caps at 200", async () => {
    api(okJson({ values: [] }))
    await run(tools.bulkGetUsers, { accountIds: ["a", "b"] })
    expect(url().searchParams.getAll("accountId")).toEqual(["a", "b"])
    await expect(run(tools.bulkGetUsers, { accountIds: Array.from({ length: 201 }, (_, i) => `u${i}`) })).rejects.toThrow(/at most 200/)
  })

  it("find-assignable-users needs a project or an issue", async () => {
    await expect(run(tools.findAssignableUsers, {})).rejects.toThrow(/project.*issueKey/)
    api(okJson([]))
    await run(tools.findAssignableUsers, { issueKey: "A-1", query: "ma" })
    expect(url().pathname).toEndWith("/user/assignable/search")
    expect(url().searchParams.get("issueKey")).toBe("A-1")
  })

  it("groups: picker, bulk, members (exactly one of id/name)", async () => {
    api(okJson({ groups: [] }))
    await run(tools.findGroups, { query: "dev", caseInsensitive: true })
    expect(url().pathname).toEndWith("/groups/picker")
    api(okJson({ values: [] }))
    await run(tools.bulkGetGroups, { groupIds: ["g1", "g2"] })
    expect(url().searchParams.getAll("groupId")).toEqual(["g1", "g2"])
    await expect(run(tools.getGroupMembers, {})).rejects.toThrow(/exactly one/)
    api(okJson({ values: [] }))
    await run(tools.getGroupMembers, { groupId: "g1", includeInactiveUsers: true })
    expect(url().pathname).toEndWith("/group/member")
    expect(url().searchParams.get("groupId")).toBe("g1")
  })
})

// =============================================================================
describe("agile — different namespace, same gateway host", () => {
  it("every agile description says it is the Software/Agile API, not REST v3", () => {
    for (const t of [tools.listBoards, tools.getBoard, tools.listSprints, tools.getSprint, tools.createSprint, tools.startSprint, tools.getSprintIssues, tools.getBacklogIssues, tools.moveIssuesToSprint]) {
      expect(t.description).toMatch(/Jira SOFTWARE \(Agile\) API.*different namespace/s)
    }
  })

  it("boards and sprints read from /rest/agile/1.0", async () => {
    api(okJson({ values: [] }))
    await run(tools.listBoards, { type: "scrum", name: "team", projectKeyOrId: "A" })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/board")
    expect(url().searchParams.get("type")).toBe("scrum")
    for (const [tool, args, p] of [
      [tools.getBoard, { boardId: 3 }, "/rest/agile/1.0/board/3"],
      [tools.getBoardConfiguration, { boardId: 3 }, "/rest/agile/1.0/board/3/configuration"],
      [tools.listSprints, { boardId: 3, state: "active,future" }, "/rest/agile/1.0/board/3/sprint"],
      [tools.getSprint, { sprintId: 9 }, "/rest/agile/1.0/sprint/9"],
    ] as const) {
      api(okJson({}))
      await run(tool, args)
      expect(url().pathname).toBe(`/ex/jira/cloud-1${p}`)
    }
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/sprint/9")
  })

  it("sprint lifecycle: create / update (no state) / start / close / delete", async () => {
    api(okJson({ id: 9 }, 201))
    await run(tools.createSprint, { name: "S1", originBoardId: 3, goal: "ship" })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/sprint")
    expect(sent()).toMatchObject({ name: "S1", originBoardId: 3, goal: "ship" })

    await expect(run(tools.updateSprint, { sprintId: 9 })).rejects.toThrow(/Nothing to update/)
    api(okJson({ id: 9 }))
    await run(tools.updateSprint, { sprintId: 9, name: "S1b" })
    expect(call().init.method).toBe("POST") // partial update
    expect(sent()).toEqual({ name: "S1b" })
    expect(Object.keys(tools.updateSprint.parameters.properties)).not.toContain("state")

    api(okJson({ id: 9 }))
    await run(tools.startSprint, { sprintId: 9, startDate: "2026-11-23T09:00:00.000+01:00", endDate: "2026-12-04T17:00:00.000+01:00" })
    expect(sent()).toEqual({ state: "active", startDate: "2026-11-23T09:00:00.000+01:00", endDate: "2026-12-04T17:00:00.000+01:00" })

    api(okJson({ id: 9 }))
    await run(tools.closeSprint, { sprintId: 9 })
    expect(sent()).toEqual({ state: "closed" })

    api(empty(204))
    await run(tools.deleteSprint, { sprintId: 9 })
    expect(call().init.method).toBe("DELETE")
  })

  it("issue lists use /rest/software/1.0 with token pagination", async () => {
    api(okJson({ issues: [], isLast: true }))
    await run(tools.getSprintIssues, { sprintId: 9, fields: ["summary", "status"], maxResults: 20, nextPageToken: "t", jql: "assignee = currentUser()" })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/software/1.0/sprint/9/issue")
    expect(url().searchParams.get("fields")).toBe("summary,status")
    expect(url().searchParams.get("nextPageToken")).toBe("t")
    api(okJson({}))
    await run(tools.getBoardIssues, { boardId: 3 })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/software/1.0/board/3/issue")
    api(okJson({}))
    await run(tools.getBacklogIssues, { boardId: 3 })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/software/1.0/board/3/backlog")
  })

  it("move-issues-to-sprint: limits, rank, one anchor", async () => {
    await expect(run(tools.moveIssuesToSprint, { sprintId: 9, issues: Array.from({ length: 51 }, (_, i) => `A-${i}`) })).rejects.toThrow(/at most 50/)
    await expect(run(tools.moveIssuesToSprint, { sprintId: 9, issues: ["A-1"], rankBeforeIssue: "A-2", rankAfterIssue: "A-3" })).rejects.toThrow(/not both/)
    api(empty(204))
    await run(tools.moveIssuesToSprint, { sprintId: 9, issues: ["A-1", "A-2"], rankBeforeIssue: "A-3" })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/sprint/9/issue")
    expect(sent()).toEqual({ issues: ["A-1", "A-2"], rankBeforeIssue: "A-3" })
  })

  it("move-issues-to-backlog: global or per-board endpoint", async () => {
    api(empty(204))
    await run(tools.moveIssuesToBacklog, { issues: ["A-1"] })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/backlog/issue")
    api(empty(204))
    await run(tools.moveIssuesToBacklog, { issues: ["A-1"], boardId: 3 })
    expect(url().pathname).toBe("/ex/jira/cloud-1/rest/agile/1.0/backlog/3/issue")
    expect(sent()).toEqual({ issues: ["A-1"] })
  })
})

// =============================================================================
describe("comments, attachments, links, reference data", () => {
  it("comments: list / get / add / update / delete with ADF bodies", async () => {
    api(okJson({ comments: [] }))
    await run(tools.listComments, { issueIdOrKey: "A-1", orderBy: "-created" })
    expect(url().pathname).toEndWith("/issue/A-1/comment")
    expect(url().searchParams.get("orderBy")).toBe("-created")
    api(okJson({}))
    await run(tools.getComment, { issueIdOrKey: "A-1", id: "10" })
    expect(url().pathname).toEndWith("/issue/A-1/comment/10")

    api(okJson({ id: "10" }, 201))
    await run(tools.addComment, { issueIdOrKey: "A-1", body: "Hello", visibility: { type: "role", value: "Administrators" } })
    expect(call().init.method).toBe("POST")
    expect(sent().body.type).toBe("doc")
    expect(sent().body.content[0].content[0].text).toBe("Hello")
    expect(sent().visibility).toEqual({ type: "role", value: "Administrators" })

    const adf = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: "u1" } }] }] }
    api(okJson({ id: "10" }))
    await run(tools.updateComment, { issueIdOrKey: "A-1", id: "10", body: adf, notifyUsers: false })
    expect(call().init.method).toBe("PUT")
    expect(sent().body).toEqual(adf)
    expect(url().searchParams.get("notifyUsers")).toBe("false")
    await expect(run(tools.addComment, { issueIdOrKey: "A-1", body: 5 })).rejects.toThrow(/plain string or an ADF/)

    api(empty(204))
    await run(tools.deleteComment, { issueIdOrKey: "A-1", id: "10" })
    expect(call().init.method).toBe("DELETE")
  })

  it("attachments: list via issue fields, get, settings, delete", async () => {
    api(okJson({ key: "A-1", fields: { attachment: [{ id: "1", filename: "a.png" }] } }))
    const r = await run(tools.listAttachments, { issueIdOrKey: "A-1" })
    expect(url().searchParams.get("fields")).toBe("attachment")
    expect(r).toEqual({ issue: "A-1", attachments: [{ id: "1", filename: "a.png" }] })
    api(okJson({ key: "A-1", fields: {} }))
    expect((await run(tools.listAttachments, { issueIdOrKey: "A-1" })).attachments).toEqual([])

    api(okJson({ id: "1" }))
    await run(tools.getAttachment, { id: "1" })
    expect(url().pathname).toEndWith("/attachment/1")
    api(okJson({ enabled: true, uploadLimit: 1000 }))
    await run(tools.getAttachmentSettings, {})
    expect(url().pathname).toEndWith("/attachment/meta")
    api(empty(204))
    await run(tools.deleteAttachment, { id: "1" })
    expect(call().init.method).toBe("DELETE")
  })

  it("add-attachment: multipart with X-Atlassian-Token: no-check, no JSON content-type", async () => {
    api(okJson([{ id: "1", filename: "hi.txt" }]))
    await run(tools.addAttachment, { issueIdOrKey: "A-1", filename: "hi.txt", contentBase64: "aGVsbG8=", mimeType: "text/plain" })
    expect(url().pathname).toEndWith("/issue/A-1/attachments")
    expect(call().init.method).toBe("POST")
    expect(headers()["X-Atlassian-Token"]).toBe("no-check")
    expect(headers()["Content-Type"]).toBeUndefined()
    const form = call().init.body as FormData
    expect(form).toBeInstanceOf(FormData)
    const file = form.get("file") as File
    expect(file.name).toBe("hi.txt")
    expect(file.type).toStartWith("text/plain")
    expect(await file.text()).toBe("hello")
  })

  it("add-attachment rejects invalid or empty base64 before any request", async () => {
    await expect(run(tools.addAttachment, { issueIdOrKey: "A-1", filename: "x", contentBase64: "not base64!!" })).rejects.toThrow(/valid standard base64/)
    await expect(run(tools.addAttachment, { issueIdOrKey: "A-1", filename: "x", contentBase64: "" })).rejects.toThrow(/contentBase64 is required/)
    expect(requests.length).toBe(0)
  })

  it("issue links: types, list (from issue), link, get, delete", async () => {
    api(okJson([{ name: "Blocks" }]))
    await run(tools.listIssueLinkTypes, {})
    expect(url().pathname).toEndWith("/issueLinkType")
    api(okJson({ key: "A-1", fields: { issuelinks: [{ id: "100" }] } }))
    expect(await run(tools.listIssueLinks, { issueIdOrKey: "A-1" })).toEqual({ issue: "A-1", issuelinks: [{ id: "100" }] })
    expect(url().searchParams.get("fields")).toBe("issuelinks")

    api(empty(201))
    expect(await run(tools.linkIssues, { type: "Blocks", inwardIssue: "A-2", outwardIssue: "A-1", comment: "dep" })).toEqual({ success: true, status: 201 })
    expect(url().pathname).toEndWith("/issueLink")
    expect(sent().type).toEqual({ name: "Blocks" })
    expect(sent().inwardIssue).toEqual({ key: "A-2" })
    expect(sent().outwardIssue).toEqual({ key: "A-1" })
    expect(sent().comment.body.type).toBe("doc")

    api(okJson({ id: "100" }))
    await run(tools.getIssueLink, { linkId: "100" })
    expect(url().pathname).toEndWith("/issueLink/100")
    api(empty(204))
    await run(tools.deleteIssueLink, { linkId: "100" })
    expect(call().init.method).toBe("DELETE")
  })

  it("priorities, statuses, resolutions, fields", async () => {
    for (const [tool, args, suffix] of [
      [tools.listPriorities, {}, "/priority"],
      [tools.listStatuses, {}, "/status"],
      [tools.listResolutions, { onlyDefault: true }, "/resolution/search"],
      [tools.listFields, {}, "/field"],
    ] as const) {
      api(okJson([]))
      await run(tool, args)
      expect(url().pathname).toEndWith(suffix)
    }
    expect(url().searchParams.toString()).toBe("")
  })
})

// =============================================================================
describe("permissions", () => {
  it("get-my-permissions: comma list + context", async () => {
    api(okJson({ permissions: {} }))
    await run(tools.getMyPermissions, { permissions: "CREATE_ISSUES,EDIT_ISSUES", projectKey: "A", issueKey: "A-1" })
    expect(url().pathname).toEndWith("/mypermissions")
    expect(url().searchParams.get("permissions")).toBe("CREATE_ISSUES,EDIT_ISSUES")
    expect(url().searchParams.get("projectKey")).toBe("A")
    expect(url().searchParams.get("issueKey")).toBe("A-1")
  })

  it("check-permissions: POST /permissions/check; needs something to check", async () => {
    await expect(run(tools.checkPermissions, {})).rejects.toThrow(/globalPermissions and\/or projectPermissions/)
    api(okJson({ projectPermissions: [] }))
    await run(tools.checkPermissions, { globalPermissions: ["ADMINISTER"], projectPermissions: [{ permissions: ["EDIT_ISSUES"], projects: [10000] }] })
    expect(call().init.method).toBe("POST")
    expect(url().pathname).toEndWith("/permissions/check")
    expect(sent().projectPermissions[0].projects).toEqual([10000])
  })

  it("get-permitted-projects and list-permission-keys", async () => {
    api(okJson({ projects: [] }))
    await run(tools.getPermittedProjects, { permissions: ["CREATE_ISSUES"] })
    expect(url().pathname).toEndWith("/permissions/project")
    expect(sent()).toEqual({ permissions: ["CREATE_ISSUES"] })
    api(okJson({ permissions: {} }))
    await run(tools.listPermissionKeys, {})
    expect(url().pathname).toEndWith("/permissions")
  })
})

// =============================================================================
describe("health check", () => {
  const status = (r: any) => JSON.stringify(r)

  it("OK: token valid, site reachable", async () => {
    api(okJson({ accountId: "u" }))
    const r = await run(tools.healthCheck, {})
    expect(r.issues ?? []).toEqual([])
    expect(r.status).not.toBe("not_ready")
    expect(status(r)).not.toMatch(/AUTH_|NO_SITES/)
  })

  it("AUTH_REQUIRED without a token", async () => {
    const r = await run(tools.healthCheck, {}, ctx({}))
    expect(r.issues[0].code).toBe("AUTH_REQUIRED")
    expect(r.status).toBe("not_ready")
    expect(requests.length).toBe(0)
  })

  it("AUTH_INVALID on 401 (accessible-resources or /myself)", async () => {
    responseQueue = [raw("{}", 401)]
    expect((await run(tools.healthCheck, {})).issues[0].code).toBe("AUTH_INVALID")
    lib.clearSiteCache()
    api(raw('{"message":"Unauthorized"}', 401))
    expect((await run(tools.healthCheck, {})).issues[0].code).toBe("AUTH_INVALID")
  })

  it("NO_SITES when the account reaches no Jira site", async () => {
    responseQueue = [sites(CONFLUENCE_ONLY)]
    const r = await run(tools.healthCheck, {})
    expect(r.issues[0].message).toMatch(/^NO_SITES/)
  })

  it("several sites without a pin still reports OK (health probes the first; tool calls demand a choice)", async () => {
    responseQueue = [sites(SITE1, SITE2), okJson({})]
    const r = await run(tools.healthCheck, {})
    expect(r.issues ?? []).toEqual([])
    expect(call().url).toStartWith("https://api.atlassian.com/ex/jira/cloud-1/")
  })

  it("rate limit and outage are distinct codes", async () => {
    api(raw("{}", 429, { "retry-after": "5" }))
    expect((await run(tools.healthCheck, {})).issues[0].code).toBe("RATE_LIMITED")
    lib.clearSiteCache()
    api(raw("oops", 503))
    expect((await run(tools.healthCheck, {})).issues[0].code).toBe("DEPENDENCY_UNAVAILABLE")
  })
})
