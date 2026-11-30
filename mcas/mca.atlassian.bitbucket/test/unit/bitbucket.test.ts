/**
 * Contract tests for mca.atlassian.bitbucket. Boundary: fetch to https://api.bitbucket.org/2.0, mocked with native Response.
 * One contract per tool: URL, method, query, body/form. NOT covered: anything needing a live Bitbucket account (README).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"

const tools = await import("../../src/tools")
const lib = await import("../../src/lib")

const API = "https://api.bitbucket.org/2.0"
const realFetch = globalThis.fetch
let requests: Array<{ url: string; init: RequestInit }> = []
let queue: Array<() => Response> = []
const okJson = (body: unknown, status = 200, headers: Record<string, string> = {}) => () => new Response(JSON.stringify(body), { status, headers })
const text = (t: string, status = 200, headers: Record<string, string> = {}) => () => new Response(t, { status, headers })
const bytes = (b: Uint8Array, status = 200) => () => new Response(b, { status })

beforeAll(() => {
  globalThis.fetch = (async (url: any, init: any) => {
    requests.push({ url: String(url), init: init ?? {} })
    const next = queue.shift()
    if (!next) throw new Error(`response queue exhausted (${String(url)})`)
    return next()
  }) as typeof fetch
})
afterEach(() => {
  requests = []
  queue = []
})
afterAll(() => {
  globalThis.fetch = realFetch
})

function ctx(secrets: Record<string, string | undefined> = { ACCESS_TOKEN: "tok-1", BITBUCKET_WORKSPACE: "acme" }): any {
  return { execution: {}, getUserSecrets: async () => secrets }
}
const api = (...r: Array<() => Response>) => {
  queue = r
}
const nth = (i: number) => requests[i]
const u = (i = 0) => new URL(nth(i).url)
const body = (i = 0) => JSON.parse(String(nth(i).init.body))
const run = (tool: any, args: Record<string, unknown>, c = ctx()) => tool.handler(args, c)
const page = (values: unknown[], extra: Record<string, unknown> = {}) => okJson({ values, page: 1, pagelen: 10, size: values.length, ...extra })

describe("auth + URL: Bearer straight to api.bitbucket.org/2.0, no cloudId, no discovery call", () => {
  it("first and only request is the API call itself", async () => {
    api(okJson({ uuid: "{u}" }))
    await run(tools.getUser, {})
    expect(requests.length).toBe(1)
    expect(nth(0).url).toBe(`${API}/user`)
    expect((nth(0).init.headers as any).Authorization).toBe("Bearer tok-1")
    expect(nth(0).url).not.toMatch(/atlassian|cloudId|accessible-resources/)
  })

  it("missing token fails with AUTH_REQUIRED before any network call", async () => {
    await expect(run(tools.getUser, {}, ctx({}))).rejects.toThrow(/AUTH_REQUIRED/)
    expect(requests.length).toBe(0)
  })

  it("buildApiUrl drops null/undefined, keeps 0/false, repeats arrays; rejects dot segments and query in path", () => {
    expect(lib.buildApiUrl("/x", { a: ["1", "2"], b: 0, c: false, d: undefined, e: null })).toBe(`${API}/x?a=1&a=2&b=0&c=false`)
    expect(() => lib.buildApiUrl("/a/../b")).toThrow(/forbidden/)
    expect(() => lib.buildApiUrl("/a?x=1")).toThrow(/forbidden/)
    expect(() => lib.buildApiUrl("a")).toThrow(/must start/)
  })

  it("slug validation rejects path injection, accepts slugs and {uuid}", () => {
    for (const bad of ["a/b", "..", "a b", "", "a?b", "-x"]) expect(() => lib.assertSlug(bad, "workspace")).toThrow()
    expect(lib.assertSlug("my-ws.1", "workspace")).toBe("my-ws.1")
    expect(lib.assertSlug("{12345678-1234-1234-1234-123456789abc}", "workspace")).toContain("{")
  })
})

describe("workspace selection — explicit, else pinned, else error (never a guess)", () => {
  it("explicit argument wins over the pinned one", async () => {
    api(page([]))
    await run(tools.listRepos, { workspace: "other" })
    expect(u().pathname).toBe("/2.0/repositories/other")
  })
  it("pinned BITBUCKET_WORKSPACE is the default", async () => {
    api(page([]))
    await run(tools.listRepos, {})
    expect(u().pathname).toBe("/2.0/repositories/acme")
  })
  it("neither: clear error, no request", async () => {
    await expect(run(tools.listRepos, {}, ctx({ ACCESS_TOKEN: "t" }))).rejects.toThrow(/workspace is required/)
    expect(requests.length).toBe(0)
  })
})

describe("error mapping — verbatim detail, no retry, no fallback", () => {
  const err = (message: string, detail?: string) => ({ type: "error", error: { message, detail } })
  it("401 → reconnect message", async () => {
    api(okJson(err("Invalid credentials"), 401))
    await expect(run(tools.getUser, {})).rejects.toThrow(/401.*Reconnect.*Invalid credentials/s)
    expect(requests.length).toBe(1)
  })
  it("403 names the scopes from x-accepted-oauth-scopes", async () => {
    api(okJson(err("Forbidden"), 403, { "x-accepted-oauth-scopes": "repository:write" }))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/x-accepted-oauth-scopes\): repository:write/)
  })
  it("404, 410 (retired functionality) and 429 (Retry-After, not retried)", async () => {
    api(okJson(err("No repository"), 404))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/404: not found/)
    api(okJson(err("CHANGE-3071 - Functionality has been deprecated"), 410))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/410.*retired.*CHANGE-3071/s)
    api(okJson(err("Too many"), 429, { "retry-after": "30" }))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/429.*Retry-After: 30 seconds.*Not retried/s)
    expect(requests.length).toBe(3)
  })
  it("field errors and non-JSON bodies are surfaced", async () => {
    api(okJson({ type: "error", error: { message: "Bad", fields: { title: ["required"] } } }, 400))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/fields: \{"title":\["required"\]\}/)
    api(text("<html>gateway</html>", 502))
    await expect(run(tools.getRepo, { repo: "r" })).rejects.toThrow(/502.*gateway/)
  })
  it("non-JSON 200 is an error, not a guess", async () => {
    api(text("not json"))
    await expect(run(tools.getUser, {})).rejects.toThrow(/non-JSON/)
  })
})

describe("response curation", () => {
  it("slim drops links but keeps html_url; list tools add has_next_page", async () => {
    api(page([{ slug: "r", links: { html: { href: "https://bitbucket.org/acme/r" }, self: { href: "x" } }, owner: { links: { avatar: {} } } }], { next: "https://api.bitbucket.org/2.0/repositories/acme?page=2" }))
    const out: any = await run(tools.listRepos, { role: "member", sort: "-updated_on", pagelen: 5, page: 1 })
    expect(out.values[0]).toEqual({ slug: "r", owner: {}, html_url: "https://bitbucket.org/acme/r" })
    expect(out.has_next_page).toBe(true)
    expect(u().searchParams.get("role")).toBe("member")
    expect(u().searchParams.get("sort")).toBe("-updated_on")
    expect(u().searchParams.get("pagelen")).toBe("5")
  })
  it("a non-collection answer to a list call throws", async () => {
    api(okJson({ nope: true }))
    await expect(run(tools.listRepos, {})).rejects.toThrow(/paginated collection/)
  })
})

describe("repos", () => {
  it("get-repo", async () => {
    api(okJson({ slug: "r" }))
    await run(tools.getRepo, { repo: "r" })
    expect(u().pathname).toBe("/2.0/repositories/acme/r")
  })
  it("create-repo POSTs to the slug path, private by default, project by key", async () => {
    api(okJson({ slug: "new" }, 200))
    await run(tools.createRepo, { repo: "new", project_key: "MARS", description: "d" })
    expect(nth(0).init.method).toBe("POST")
    expect(u().pathname).toBe("/2.0/repositories/acme/new")
    expect(body()).toEqual({ scm: "git", is_private: true, description: "d", project: { key: "MARS" } })
  })
  it("search-repos builds a q filter and refuses quotes (no filter injection)", async () => {
    api(page([]))
    await run(tools.searchRepos, { query: "api" })
    expect(u().searchParams.get("q")).toBe('(name ~ "api" OR description ~ "api")')
    await expect(run(tools.searchRepos, { query: 'x" OR true' })).rejects.toThrow(/double quotes/)
  })
})

describe("pull requests", () => {
  it("list-pulls maps open/closed/all onto Bitbucket states", async () => {
    api(page([]), page([]), page([]))
    await run(tools.listPulls, { repo: "r" })
    await run(tools.listPulls, { repo: "r", state: "closed" })
    await run(tools.listPulls, { repo: "r", state: "all" })
    expect(u(0).searchParams.getAll("state")).toEqual(["OPEN"])
    expect(u(1).searchParams.getAll("state")).toEqual(["MERGED", "DECLINED", "SUPERSEDED"])
    expect(u(2).searchParams.getAll("state")).toEqual(["OPEN", "MERGED", "DECLINED", "SUPERSEDED"])
    await expect(run(tools.listPulls, { repo: "r", state: "weird" })).rejects.toThrow(/state must be/)
  })
  it("get-pull / files / commits / comments hit the right endpoints", async () => {
    api(okJson({ id: 7 }), page([]), page([]), page([]))
    await run(tools.getPull, { repo: "r", pull_number: 7 })
    await run(tools.listPrFiles, { repo: "r", pull_number: 7 })
    await run(tools.listPrCommits, { repo: "r", pull_number: 7 })
    await run(tools.listPrReviewComments, { repo: "r", pull_number: 7 })
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/2.0/repositories/acme/r/pullrequests/7",
      "/2.0/repositories/acme/r/pullrequests/7/diffstat",
      "/2.0/repositories/acme/r/pullrequests/7/commits",
      "/2.0/repositories/acme/r/pullrequests/7/comments",
    ])
  })
  it("create-pull maps head/base/body and reviewer UUIDs", async () => {
    api(okJson({ id: 1 }, 201))
    await run(tools.createPull, { repo: "r", title: "T", head: "feat", base: "main", body: "B", draft: true, reviewers: ["{aa}"] })
    expect(nth(0).init.method).toBe("POST")
    expect(body()).toEqual({
      title: "T", description: "B", source: { branch: { name: "feat" } }, destination: { branch: { name: "main" } }, draft: true, reviewers: [{ uuid: "{aa}" }],
    })
  })
  it("create-pull without base omits destination (Bitbucket default branch)", async () => {
    api(okJson({ id: 1 }, 201))
    await run(tools.createPull, { repo: "r", title: "T", head: "feat" })
    expect(body().destination).toBeUndefined()
  })
  it("merge-pull: POST /merge with native strategy, async=false", async () => {
    api(okJson({ state: "MERGED" }))
    await run(tools.mergePull, { repo: "r", pull_number: 7, merge_strategy: "squash", message: "m", close_source_branch: true })
    expect(u().pathname).toBe("/2.0/repositories/acme/r/pullrequests/7/merge")
    expect(u().searchParams.get("async")).toBe("false")
    expect(body()).toEqual({ merge_strategy: "squash", message: "m", close_source_branch: true })
  })
  it("merge-pull: 202 means queued (merge queue), reported honestly", async () => {
    api(text("", 202, { location: "https://api.bitbucket.org/2.0/repositories/acme/r/pullrequests/7/merge/task-status/abc" }))
    const out: any = await run(tools.mergePull, { repo: "r", pull_number: 7 })
    expect(out.queued).toBe(true)
    expect(out.location).toMatch(/task-status/)
  })
  it("merge-pull rejects an unknown strategy before any request", async () => {
    await expect(run(tools.mergePull, { repo: "r", pull_number: 7, merge_strategy: "rebase" })).rejects.toThrow(/merge_strategy must be/)
    expect(requests.length).toBe(0)
  })
  it("request-reviewers keeps existing reviewers, dedups, PUTs the full document", async () => {
    api(
      okJson({ title: "T", description: "D", state: "OPEN", close_source_branch: false, destination: { branch: { name: "main" } }, reviewers: [{ uuid: "{a}" }] }),
      okJson({ id: 7 }),
    )
    await run(tools.requestReviewers, { repo: "r", pull_number: 7, reviewers: ["{a}", "{b}"] })
    expect(nth(1).init.method).toBe("PUT")
    expect(body(1)).toEqual({ title: "T", description: "D", close_source_branch: false, destination: { branch: { name: "main" } }, reviewers: [{ uuid: "{a}" }, { uuid: "{b}" }] })
  })
  it("request-reviewers refuses a non-open PR (no PUT sent)", async () => {
    api(okJson({ title: "T", state: "MERGED" }))
    await expect(run(tools.requestReviewers, { repo: "r", pull_number: 7, reviewers: ["{b}"] })).rejects.toThrow(/Only OPEN/)
    expect(requests.length).toBe(1)
  })
})

describe("create-pr-review — approve and request-changes are different endpoints", () => {
  it("APPROVE → POST /approve (no body needed)", async () => {
    api(okJson({ approved: true }))
    const out: any = await run(tools.createPrReview, { repo: "r", pull_number: 7, event: "APPROVE" })
    expect(u().pathname).toBe("/2.0/repositories/acme/r/pullrequests/7/approve")
    expect(nth(0).init.method).toBe("POST")
    expect(out.verdict).toBe("APPROVE")
  })
  it("REQUEST_CHANGES → comment first, then POST /request-changes", async () => {
    api(okJson({ id: 11 }, 201), okJson({ state: "changes_requested" }))
    await run(tools.createPrReview, { repo: "r", pull_number: 7, event: "REQUEST_CHANGES", body: "fix this" })
    expect(requests.map((r) => new URL(r.url).pathname.split("/").pop())).toEqual(["comments", "request-changes"])
    expect(body(0)).toEqual({ content: { raw: "fix this" } })
  })
  it("REQUEST_CHANGES / COMMENT without body are refused locally", async () => {
    await expect(run(tools.createPrReview, { repo: "r", pull_number: 7, event: "REQUEST_CHANGES" })).rejects.toThrow(/body is required/)
    await expect(run(tools.createPrReview, { repo: "r", pull_number: 7, event: "COMMENT" })).rejects.toThrow(/body is required/)
    expect(requests.length).toBe(0)
  })
  it("COMMENT with inline comments posts inline {path,to}; no verdict call", async () => {
    api(okJson({ id: 1 }, 201), okJson({ id: 2 }, 201))
    await run(tools.createPrReview, { repo: "r", pull_number: 7, event: "COMMENT", body: "general", comments: [{ path: "a.ts", line: 3, body: "nit" }] })
    expect(requests.length).toBe(2)
    expect(body(1)).toEqual({ content: { raw: "nit" }, inline: { path: "a.ts", to: 3 } })
  })
  it("verdict failure after comments names the comment ids already posted (no silent partial)", async () => {
    api(okJson({ id: 11 }, 201), okJson({ type: "error", error: { message: "You can't request changes on your own PR" } }, 400))
    await expect(run(tools.createPrReview, { repo: "r", pull_number: 7, event: "REQUEST_CHANGES", body: "x" })).rejects.toThrow(/own PR.*ids 11/s)
  })
})

describe("branches", () => {
  it("list-branches builds a name filter", async () => {
    api(page([]))
    await run(tools.listBranches, { repo: "r", query: "feat" })
    expect(u().pathname).toBe("/2.0/repositories/acme/r/refs/branches")
    expect(u().searchParams.get("q")).toBe('name ~ "feat"')
  })
  it("get-branch keeps slashes in the branch name", async () => {
    api(okJson({ name: "feature/x" }))
    await run(tools.getBranch, { repo: "r", branch: "feature/x" })
    expect(u().pathname).toBe("/2.0/repositories/acme/r/refs/branches/feature/x")
  })
  it("create-branch resolves the main branch then its head hash, then POSTs the hash", async () => {
    api(okJson({ mainbranch: { name: "main" } }), okJson({ target: { hash: "abc123" } }), okJson({ name: "new" }, 201))
    await run(tools.createBranch, { repo: "r", branch: "new" })
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/2.0/repositories/acme/r", "/2.0/repositories/acme/r/refs/branches/main", "/2.0/repositories/acme/r/refs/branches",
    ])
    expect(body(2)).toEqual({ name: "new", target: { hash: "abc123" } })
  })
  it("create-branch with target_hash skips the lookups; both sources is an error; empty repo is an error", async () => {
    api(okJson({ name: "n" }, 201))
    await run(tools.createBranch, { repo: "r", branch: "n", target_hash: "deadbeef" })
    expect(requests.length).toBe(1)
    await expect(run(tools.createBranch, { repo: "r", branch: "n", target_hash: "a", from_branch: "b" })).rejects.toThrow(/either/)
    api(okJson({ mainbranch: null }))
    await expect(run(tools.createBranch, { repo: "r", branch: "n" })).rejects.toThrow(/no main branch/)
  })
})

describe("commits", () => {
  it("list-commits: all branches by default; branch/path/exclude honoured", async () => {
    api(page([]), page([]))
    await run(tools.listCommits, { repo: "r" })
    await run(tools.listCommits, { repo: "r", branch: "feature/x", path: "src/a.ts", exclude: "main" })
    expect(u(0).pathname).toBe("/2.0/repositories/acme/r/commits")
    expect(u(1).pathname).toBe("/2.0/repositories/acme/r/commits/feature/x")
    expect(u(1).searchParams.get("path")).toBe("src/a.ts")
    expect(u(1).searchParams.get("exclude")).toBe("main")
  })
  it("get-commit", async () => {
    api(okJson({ hash: "abc" }))
    await run(tools.getCommit, { repo: "r", sha: "abc123" })
    expect(u().pathname).toBe("/2.0/repositories/acme/r/commit/abc123")
  })
  it("compare-commits: BASE...HEAD → diffstat/HEAD..BASE?topic=true + commits include HEAD exclude BASE", async () => {
    api(page([{ status: "modified" }]), page([{ hash: "h" }]))
    const out: any = await run(tools.compareCommits, { repo: "r", basehead: "main...feature/x" })
    expect(decodeURIComponent(u(0).pathname)).toBe("/2.0/repositories/acme/r/diffstat/feature/x..main")
    expect(u(0).searchParams.get("topic")).toBe("true")
    expect(u(1).pathname).toBe("/2.0/repositories/acme/r/commits/feature/x")
    expect(u(1).searchParams.get("exclude")).toBe("main")
    expect(out.base).toBe("main")
    expect(out.head).toBe("feature/x")
    expect(out.patch).toBeUndefined()
  })
  it("compare-commits patch=true fetches /diff as text and truncates", async () => {
    api(page([]), page([]), text("x".repeat(100)))
    const out: any = await run(tools.compareCommits, { repo: "r", basehead: "a...b", patch: true, max_patch_chars: 10 })
    expect(u(2).pathname).toMatch(/\/diff\//)
    expect(out.patch).toBe("x".repeat(10))
    expect(out.patch_truncated).toBe(true)
  })
  it("compare-commits rejects a malformed basehead and unsafe revs", async () => {
    await expect(run(tools.compareCommits, { repo: "r", basehead: "main..feat" })).rejects.toThrow(/BASE\.\.\.HEAD/)
    await expect(run(tools.listCommits, { repo: "r", branch: "a b" })).rejects.toThrow(/branch must be/)
    expect(requests.length).toBe(0)
  })
})

describe("pipelines (GitHub Actions analogue)", () => {
  const PIPE = "/2.0/repositories/acme/r/pipelines"
  it("list-pipelines filters and sorts newest first by default", async () => {
    api(page([]))
    await run(tools.listPipelines, { repo: "r", branch: "main", status: "COMPLETED" })
    expect(u().pathname).toBe(PIPE)
    expect(u().searchParams.get("target.branch")).toBe("main")
    expect(u().searchParams.get("status")).toBe("COMPLETED")
    expect(u().searchParams.get("sort")).toBe("-created_on")
  })
  it("uuid accepted with or without braces; always sent braced+encoded; junk refused", async () => {
    api(okJson({}), okJson({}))
    await run(tools.getPipeline, { repo: "r", pipeline_uuid: "12345678-1234-1234-1234-123456789abc" })
    await run(tools.getPipeline, { repo: "r", pipeline_uuid: "{12345678-1234-1234-1234-123456789abc}" })
    expect(nth(0).url).toBe(`${API}/repositories/acme/r/pipelines/%7B12345678-1234-1234-1234-123456789abc%7D`)
    expect(nth(1).url).toBe(nth(0).url)
    await expect(run(tools.getPipeline, { repo: "r", pipeline_uuid: "../x" })).rejects.toThrow(/UUID/)
  })
  it("list-pipeline-steps and step log (tail only)", async () => {
    const id = "12345678-1234-1234-1234-123456789abc"
    api(page([]), text("0123456789"))
    await run(tools.listPipelineSteps, { repo: "r", pipeline_uuid: id })
    const out: any = await run(tools.getPipelineStepLog, { repo: "r", pipeline_uuid: id, step_uuid: id, tail_chars: 4 })
    expect(u(0).pathname).toMatch(/\/steps$/)
    expect(u(1).pathname).toMatch(/\/steps\/%7B.*%7D\/log$/i)
    expect(out).toEqual({ log: "6789", total_chars: 10, truncated: true })
  })
  it("trigger-pipeline: branch target, custom selector, variables", async () => {
    api(okJson({ uuid: "{x}" }, 201))
    await run(tools.triggerPipeline, { repo: "r", ref_name: "main", pipeline: "deploy", commit: "abc", variables: { ENV: "stg", N: 3 } })
    expect(nth(0).init.method).toBe("POST")
    expect(u().pathname).toBe(PIPE)
    expect(body()).toEqual({
      target: { type: "pipeline_ref_target", ref_type: "branch", ref_name: "main", commit: { type: "commit", hash: "abc" }, selector: { type: "custom", pattern: "deploy" } },
      variables: [{ key: "ENV", value: "stg" }, { key: "N", value: "3" }],
    })
  })
  it("trigger-pipeline requires an explicit ref (nothing guessed) and validates ref_type", async () => {
    await expect(run(tools.triggerPipeline, { repo: "r" })).rejects.toThrow(/ref_name is required/)
    await expect(run(tools.triggerPipeline, { repo: "r", ref_name: "x", ref_type: "nope" })).rejects.toThrow(/ref_type must be/)
    await expect(run(tools.triggerPipeline, { repo: "r", ref_name: "x", variables: { A: { b: 1 } } })).rejects.toThrow(/variables\.A/)
    expect(requests.length).toBe(0)
  })
  it("stop-pipeline POSTs stopPipeline and reports success on empty body", async () => {
    api(text("", 204))
    const out: any = await run(tools.stopPipeline, { repo: "r", pipeline_uuid: "12345678-1234-1234-1234-123456789abc" })
    expect(u().pathname).toMatch(/\/stopPipeline$/)
    expect(out).toEqual({ success: true, status: 204 })
  })
})

describe("files — src endpoint", () => {
  it("get-file-content: meta first, then raw bytes; text decoded as utf-8", async () => {
    api(okJson({ mainbranch: { name: "main" } }), okJson({ type: "commit_file", size: 5, path: "a/b.txt" }), text("héllo"))
    const out: any = await run(tools.getFileContent, { repo: "r", path: "a/b.txt" })
    expect(u(1).pathname).toBe("/2.0/repositories/acme/r/src/main/a/b.txt")
    expect(u(1).searchParams.get("format")).toBe("meta")
    expect(out).toMatchObject({ type: "file", encoding: "utf-8", content: "héllo", ref: "main", path: "a/b.txt" })
  })
  it("get-file-content: binary comes back base64 and byte-exact", async () => {
    const bin = new Uint8Array([0x89, 0x50, 0x00, 0xff])
    api(okJson({ type: "commit_file", size: 4, path: "x.png" }), bytes(bin))
    const out: any = await run(tools.getFileContent, { repo: "r", path: "x.png", ref: "v1" })
    expect(out.encoding).toBe("base64")
    expect(Buffer.from(out.content, "base64")).toEqual(Buffer.from(bin))
  })
  it("get-file-content: directory listing, root listing, oversize refusal, LFS redirect not followed", async () => {
    api(okJson({ type: "commit_directory", path: "src" }), page([{ path: "src/a.ts", type: "commit_file" }]))
    const dir: any = await run(tools.getFileContent, { repo: "r", path: "src", ref: "main" })
    expect(dir.type).toBe("directory")
    expect(dir.values.length).toBe(1)

    api(page([]))
    const root: any = await run(tools.getFileContent, { repo: "r", path: "", ref: "main" })
    expect(root.type).toBe("directory")
    expect(u(requests.length - 1).pathname).toBe("/2.0/repositories/acme/r/src/main/")

    api(okJson({ type: "commit_file", size: 9_000_000 }))
    await expect(run(tools.getFileContent, { repo: "r", path: "big.bin", ref: "main" })).rejects.toThrow(/over max_bytes/)

    api(okJson({ type: "commit_file", size: 10 }), text("", 301, { location: "https://media.example/lfs" }))
    await expect(run(tools.getFileContent, { repo: "r", path: "lfs.bin", ref: "main" })).rejects.toThrow(/LFS.*not followed|redirects are not followed/s)
    expect(requests.every((r) => (r.init as any).redirect === "manual")).toBe(true)
  })
  it("get-file-content rejects dot segments", async () => {
    await expect(run(tools.getFileContent, { repo: "r", path: "../etc/passwd", ref: "main" })).rejects.toThrow(/"\.\."/)
    expect(requests.length).toBe(0)
  })
  it("create-or-update-file: multipart FORM (not JSON), file field named by path, commit hash from Location", async () => {
    api(text("", 201, { location: "https://api.bitbucket.org/2.0/repositories/acme/r/commit/0123abcd" }))
    const out: any = await run(tools.createOrUpdateFile, { repo: "r", path: "docs/a.md", content: "hi", message: "add", branch: "feat", parent_commit: "p1", author: "A <a@x.io>" })
    const init = nth(0).init
    expect(init.method).toBe("POST")
    expect(u().pathname).toBe("/2.0/repositories/acme/r/src")
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.headers as any)["Content-Type"]).toBeUndefined() // boundary is set by fetch
    const form = init.body as FormData
    expect(form.get("message")).toBe("add")
    expect(form.get("branch")).toBe("feat")
    expect(form.get("parents")).toBe("p1")
    expect(form.get("author")).toBe("A <a@x.io>")
    const file = form.get("/docs/a.md") as File
    expect(await file.text()).toBe("hi")
    expect(out).toMatchObject({ success: true, status: 201, hash: "0123abcd", path: "docs/a.md" })
  })
  it("create-or-update-file base64 content is decoded to bytes", async () => {
    api(text("", 201))
    await run(tools.createOrUpdateFile, { repo: "r", path: "b.bin", content: Buffer.from([1, 2, 0, 255]).toString("base64"), encoding: "base64", message: "m" })
    const file = (nth(0).init.body as FormData).get("/b.bin") as File
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from([1, 2, 0, 255]))
    expect((nth(0).init.body as FormData).get("branch")).toBeNull()
  })
})

describe("search-code — POST /workspaces/{ws}/codesearch", () => {
  it("single filter, combined filters, pagination pair", async () => {
    api(okJson({ matched_files: [] }), okJson({ matched_files: [] }))
    await run(tools.searchCode, { query: "logr", repo: "api-*", language: "go", path: "cmd/*/main.go", max_results: 10 })
    expect(u(0).pathname).toBe("/2.0/workspaces/acme/codesearch")
    expect(nth(0).init.method).toBe("POST")
    expect(body(0)).toEqual({
      query: { search_term: "logr", filters: { and: [{ attribute: "repository", wildcard: "api-*" }, { attribute: "language", eq: "go" }, { attribute: "path", wildcard: "cmd/*/main.go" }] } },
      config: { max_results: 10 },
    })
    await run(tools.searchCode, { query: "x", extension: "ts", request_id: "r1", next_cursor: "c1" })
    expect(body(1).query.filters).toEqual({ attribute: "extension", eq: "ts" })
    expect(body(1).pagination).toEqual({ next_cursor: "c1" })
    expect(body(1).request_id).toBe("r1")
  })
  it("validates max_results and the request_id/next_cursor pair before any request", async () => {
    await expect(run(tools.searchCode, { query: "x", max_results: 500 })).rejects.toThrow(/between 1 and 100/)
    await expect(run(tools.searchCode, { query: "x", request_id: "a" })).rejects.toThrow(/together/)
    expect(requests.length).toBe(0)
  })
  it("403 from identity-less credentials is surfaced verbatim, not masked", async () => {
    api(okJson({ type: "error", error: { message: "Credential does not identify a user" } }, 403))
    await expect(run(tools.searchCode, { query: "x" })).rejects.toThrow(/403.*does not identify a user/s)
  })
})

describe("identity", () => {
  it("get-user", async () => {
    api(okJson({ uuid: "{u}", display_name: "Ada", links: { self: {} } }))
    expect(await run(tools.getUser, {})).toEqual({ uuid: "{u}", display_name: "Ada" })
  })
  it("get-workspace-context: user + pinned default + workspaces list", async () => {
    api(okJson({ uuid: "{u}" }), page([{ workspace: { slug: "acme" }, administrator: true }]))
    const out: any = await run(tools.getWorkspaceContext, {})
    expect(u(1).pathname).toBe("/2.0/user/workspaces")
    expect(out.default_workspace).toBe("acme")
    expect(out.workspaces[0].workspace.slug).toBe("acme")
    expect(out.user.uuid).toBe("{u}")
  })
  it("get-workspace-context without a pinned workspace reports null (works without one)", async () => {
    api(okJson({ uuid: "{u}" }), page([]))
    const out: any = await run(tools.getWorkspaceContext, {}, ctx({ ACCESS_TOKEN: "t" }))
    expect(out.default_workspace).toBeNull()
  })
})

describe("health check", () => {
  const hc = (c: any) => (tools.healthCheck as any).handler({}, c)
  it("OK / AUTH_REQUIRED / AUTH_INVALID / rate limited", async () => {
    api(okJson({ uuid: "{u}" }))
    expect(JSON.stringify(await hc(ctx()))).not.toMatch(/AUTH_/)
    expect(JSON.stringify(await hc(ctx({})))).toMatch(/AUTH_REQUIRED/)
    api(okJson({ type: "error", error: { message: "bad" } }, 401))
    expect(JSON.stringify(await hc(ctx()))).toMatch(/AUTH_INVALID/)
    api(okJson({ type: "error", error: { message: "slow" } }, 429, { "retry-after": "5" }))
    expect(JSON.stringify(await hc(ctx()))).toMatch(/RATE_LIMITED/)
  })
})
