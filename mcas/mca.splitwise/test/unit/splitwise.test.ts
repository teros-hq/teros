/**
 * Contract tests for mca.splitwise.
 *
 * Boundary: fetch to https://secure.splitwise.com/api/v3.0 with a Bearer API key,
 * mocked with native Response. Covers URL/param building, argument flattening,
 * the HTTP-200-but-failed body handling and one happy path per resource family.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test"

const tools = await import("../../src/tools")
const lib = await import("../../src/lib")

const realFetch = globalThis.fetch
let requests: Array<{ url: string; init: RequestInit }> = []
let responseQueue: Array<() => Response> = []
const okJson = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status })

beforeAll(() => {
  // biome-ignore lint/suspicious/noExplicitAny: fetch-compatible signature
  globalThis.fetch = (async (url: any, init: any) => {
    requests.push({ url: String(url), init })
    const next = responseQueue.shift()
    if (!next) throw new Error("response queue exhausted — test misconfigured")
    return next()
  }) as typeof fetch
})
afterEach(() => {
  requests = []
  responseQueue = []
})
afterAll(() => {
  globalThis.fetch = realFetch
})

// biome-ignore lint/suspicious/noExplicitAny: fake context with the used surface
function ctx(secrets: Record<string, string | undefined> = { SPLITWISE_API_KEY: "sw_test" }): any {
  return { execution: {}, getUserSecrets: async () => secrets }
}
const body = () => JSON.parse(String(requests[0].init.body))

describe("URL / param building", () => {
  it("buildUrl drops undefined/null, keeps 0 and false", () => {
    expect(lib.buildUrl("/get_expenses", { group_id: 0, friend_id: undefined, limit: 5, x: null, y: false })).toBe(
      "https://secure.splitwise.com/api/v3.0/get_expenses?group_id=0&limit=5&y=false",
    )
    expect(lib.buildUrl("/get_groups")).toBe("https://secure.splitwise.com/api/v3.0/get_groups")
  })

  it("list-expenses sends every documented filter; group_id 0 is kept", async () => {
    responseQueue = [okJson({ expenses: [] })]
    await tools.listExpenses.handler(
      {
        group_id: 0,
        friend_id: 7,
        dated_after: "2026-01-01T00:00:00Z",
        dated_before: "2026-02-01T00:00:00Z",
        updated_after: "2026-01-05T00:00:00Z",
        updated_before: "2026-02-05T00:00:00Z",
        limit: 10,
        offset: 20,
      },
      ctx(),
    )
    const u = new URL(requests[0].url)
    expect(u.pathname).toBe("/api/v3.0/get_expenses")
    expect(Object.fromEntries(u.searchParams)).toEqual({
      group_id: "0",
      friend_id: "7",
      dated_after: "2026-01-01T00:00:00Z",
      dated_before: "2026-02-01T00:00:00Z",
      updated_after: "2026-01-05T00:00:00Z",
      updated_before: "2026-02-05T00:00:00Z",
      limit: "10",
      offset: "20",
    })
    expect(requests[0].init.method).toBe("GET")
    expect(requests[0].init.body).toBeUndefined()
  })

  it("Bearer header + JSON content-type on POST, none on GET", async () => {
    responseQueue = [okJson({ comment: {} })]
    await tools.createComment.handler({ expense_id: 5, content: "hi" }, ctx())
    expect(requests[0].init.headers).toEqual({
      Authorization: "Bearer sw_test",
      Accept: "application/json",
      "Content-Type": "application/json",
    })
    responseQueue = [okJson({ user: {} })]
    await tools.getCurrentUser.handler({}, ctx())
    expect((requests[1].init.headers as Record<string, string>)["Content-Type"]).toBeUndefined()
  })

  it("rejects non-integer ids before touching the network", async () => {
    await expect(tools.getUser.handler({ id: "abc" }, ctx())).rejects.toThrow("id must be an integer")
    await expect(tools.getGroup.handler({}, ctx())).rejects.toThrow("id is required")
    expect(requests).toEqual([])
  })
})

describe("share flattening (users__N__*)", () => {
  it("flattens user_id and email-identified shares", () => {
    expect(
      lib.flattenUserShares([
        { user_id: 11, paid_share: "30.00", owed_share: "15.00" },
        { email: "a@b.co", first_name: "A", last_name: "B", paid_share: 0, owed_share: "15" },
      ]),
    ).toEqual({
      users__0__user_id: 11,
      users__0__paid_share: "30.00",
      users__0__owed_share: "15.00",
      users__1__email: "a@b.co",
      users__1__first_name: "A",
      users__1__last_name: "B",
      users__1__paid_share: "0",
      users__1__owed_share: "15",
    })
  })

  it("rejects unidentified users, bad money and empty lists", () => {
    expect(() => lib.flattenUserShares([{ email: "a@b.co", paid_share: "1", owed_share: "1" }])).toThrow(
      "user_id, or email + first_name + last_name",
    )
    expect(() => lib.flattenUserShares([{ user_id: 1, paid_share: "1.234", owed_share: "1" }])).toThrow("paid_share")
    expect(() => lib.flattenUserShares([{ user_id: 1, paid_share: "-1", owed_share: "1" }])).toThrow("paid_share")
    expect(() => lib.flattenUserShares([])).toThrow("non-empty")
  })
})

describe("200-OK-but-failed bodies are errors", () => {
  it("success:false with errors → throws with the detail", async () => {
    responseQueue = [okJson({ success: false, errors: { expense: ["does not exist, or has already been deleted"] } })]
    await expect(tools.deleteExpense.handler({ id: 1 }, ctx())).rejects.toThrow(
      "expense: does not exist, or has already been deleted",
    )
  })

  it("success:false without detail still throws", async () => {
    responseQueue = [okJson({ success: false })]
    await expect(tools.restoreGroup.handler({ id: 1 }, ctx())).rejects.toThrow("no error detail returned")
  })

  it("create-expense with non-empty errors object throws (no `success` field)", async () => {
    responseQueue = [okJson({ expenses: [], errors: { base: ["Invalid category"] } })]
    await expect(
      tools.createExpense.handler({ cost: "10.00", description: "x", group_id: 3, split_equally: true }, ctx()),
    ).rejects.toThrow("base: Invalid category")
  })

  it("empty errors ({} / []) and success:true are real successes", async () => {
    responseQueue = [okJson({ success: true, errors: {} })]
    expect(await tools.deleteExpense.handler({ id: 1 }, ctx())).toEqual({ success: true, errors: {} })
    responseQueue = [okJson({ expenses: [{ id: 9 }], errors: [] })]
    expect(
      await tools.createExpense.handler({ cost: "10.00", description: "x", group_id: 3, split_equally: true }, ctx()),
    ).toEqual({ expenses: [{ id: 9 }], errors: [] })
  })

  it("string `error` field throws; non-JSON 200 throws", async () => {
    responseQueue = [okJson({ error: "Invalid API request" })]
    await expect(tools.getCurrentUser.handler({}, ctx())).rejects.toThrow("Invalid API request")
    responseQueue = [() => new Response("<html>", { status: 200 })]
    await expect(tools.getCurrentUser.handler({}, ctx())).rejects.toThrow("non-JSON")
  })
})

describe("auth and HTTP errors", () => {
  it("no key → actionable error, no network", async () => {
    await expect(tools.getCurrentUser.handler({}, ctx({}))).rejects.toThrow(lib.MISSING_KEY_MESSAGE)
    expect(requests).toEqual([])
  })

  it("401 → actionable re-auth message, not a stack of raw JSON", async () => {
    responseQueue = [okJson({ error: "Invalid API request: unauthorized" }, 401)]
    await expect(tools.listGroups.handler({}, ctx())).rejects.toThrow(lib.AUTH_FAILED_MESSAGE)
  })

  it("403 / 404 / 429 / 500 map to clear messages (no retries)", async () => {
    for (const [status, text] of [
      [403, "forbidden"],
      [404, "not found"],
      [429, "rate limit exceeded"],
      [500, "Splitwise API error 500"],
    ] as const) {
      responseQueue = [okJson({ errors: { base: ["nope"] } }, status)]
      await expect(tools.getGroup.handler({ id: 1 }, ctx())).rejects.toThrow(text)
    }
    expect(requests.length).toBe(4)
  })

  it("health check reports AUTH_REQUIRED without key and AUTH_INVALID on 401", async () => {
    const r1 = await tools.healthCheck.handler({}, ctx({}))
    expect(JSON.stringify(r1)).toContain("AUTH_REQUIRED")
    responseQueue = [okJson({ error: "x" }, 401)]
    const r2 = await tools.healthCheck.handler({}, ctx())
    expect(JSON.stringify(r2)).toContain("AUTH_INVALID")
  })
})

describe("happy path per resource family", () => {
  it("users: get-current-user / get-user / update-user", async () => {
    responseQueue = [okJson({ user: { id: 1 } }), okJson({ user: { id: 2 } }), okJson({ user: { id: 1 } })]
    expect(await tools.getCurrentUser.handler({}, ctx())).toEqual({ user: { id: 1 } })
    await tools.getUser.handler({ id: 2 }, ctx())
    await tools.updateUser.handler({ id: 1, default_currency: "EUR" }, ctx())
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/api/v3.0/get_current_user",
      "/api/v3.0/get_user/2",
      "/api/v3.0/update_user/1",
    ])
    expect(JSON.parse(String(requests[2].init.body))).toEqual({ default_currency: "EUR" })
    await expect(tools.updateUser.handler({ id: 1 }, ctx())).rejects.toThrow("at least one field")
  })

  it("groups: create flattens users; add/remove/delete/restore hit the right endpoints", async () => {
    responseQueue = Array.from({ length: 6 }, () => okJson({ success: true, group: {} }))
    await tools.createGroup.handler(
      { name: "Trip", group_type: "trip", simplify_by_default: true, users: [{ email: "x@y.z", first_name: "X" }, { user_id: 4 }] },
      ctx(),
    )
    expect(body()).toEqual({
      name: "Trip",
      group_type: "trip",
      simplify_by_default: true,
      users__0__first_name: "X",
      users__0__email: "x@y.z",
      users__1__user_id: 4,
    })
    await tools.addUserToGroup.handler({ group_id: 1, user_id: 2 }, ctx())
    await tools.addUserToGroup.handler({ group_id: 1, first_name: "A", last_name: "B", email: "a@b.co" }, ctx())
    await tools.removeUserFromGroup.handler({ group_id: 1, user_id: 2 }, ctx())
    await tools.deleteGroup.handler({ id: 1 }, ctx())
    await tools.restoreGroup.handler({ id: 1 }, ctx())
    expect(requests.slice(1).map((r) => new URL(r.url).pathname)).toEqual([
      "/api/v3.0/add_user_to_group",
      "/api/v3.0/add_user_to_group",
      "/api/v3.0/remove_user_from_group",
      "/api/v3.0/delete_group/1",
      "/api/v3.0/undelete_group/1",
    ])
    expect(JSON.parse(String(requests[1].init.body))).toEqual({ group_id: 1, user_id: 2 })
    await expect(tools.addUserToGroup.handler({ group_id: 1, first_name: "A" }, ctx())).rejects.toThrow("all of first_name")
    await expect(tools.createGroup.handler({ name: "x", group_type: "boat" }, ctx())).rejects.toThrow("group_type")
    await expect(tools.listGroups.handler({}, ctx({}))).rejects.toThrow("not configured")
  })

  it("friends: list/get/create/create-batch/delete", async () => {
    responseQueue = Array.from({ length: 5 }, () => okJson({ success: true, friends: [] }))
    await tools.listFriends.handler({}, ctx())
    await tools.getFriend.handler({ id: 3 }, ctx())
    await tools.createFriend.handler({ user_email: "a@b.co", user_first_name: "A" }, ctx())
    await tools.createFriends.handler({ users: [{ email: "a@b.co", first_name: "A" }, { email: "c@d.co" }] }, ctx())
    await tools.deleteFriend.handler({ id: 3 }, ctx())
    expect(requests.map((r) => new URL(r.url).pathname.replace("/api/v3.0", ""))).toEqual([
      "/get_friends",
      "/get_friend/3",
      "/create_friend",
      "/create_friends",
      "/delete_friend/3",
    ])
    expect(JSON.parse(String(requests[2].init.body))).toEqual({ user_email: "a@b.co", user_first_name: "A" })
    expect(JSON.parse(String(requests[3].init.body))).toEqual({
      users__0__first_name: "A",
      users__0__email: "a@b.co",
      users__1__email: "c@d.co",
    })
    await expect(tools.createFriends.handler({ users: [{ first_name: "A" }] }, ctx())).rejects.toThrow("email")
  })

  it("expenses: split_equally mode", async () => {
    responseQueue = [okJson({ expenses: [{ id: 1 }], errors: {} })]
    await tools.createExpense.handler(
      {
        cost: 42,
        description: "Dinner",
        group_id: 5,
        split_equally: true,
        details: "n",
        date: "2026-11-01T20:00:00Z",
        repeat_interval: "monthly",
        currency_code: "EUR",
        category_id: 13,
      },
      ctx(),
    )
    expect(new URL(requests[0].url).pathname).toBe("/api/v3.0/create_expense")
    expect(body()).toEqual({
      cost: "42",
      description: "Dinner",
      group_id: 5,
      split_equally: true,
      details: "n",
      date: "2026-11-01T20:00:00Z",
      repeat_interval: "monthly",
      currency_code: "EUR",
      category_id: 13,
    })
  })

  it("expenses: per-user shares (group_id 0) and mode validation", async () => {
    responseQueue = [okJson({ expenses: [{ id: 2 }], errors: {} })]
    await tools.createExpense.handler(
      { cost: "20.00", description: "Taxi", group_id: 0, users: [{ user_id: 1, paid_share: "20.00", owed_share: "10.00" }, { user_id: 2, paid_share: "0.00", owed_share: "10.00" }] },
      ctx(),
    )
    expect(body()).toMatchObject({ group_id: 0, users__1__owed_share: "10.00", users__0__user_id: 1 })
    const base = { cost: "1.00", description: "x" }
    await expect(tools.createExpense.handler({ ...base, group_id: 0, split_equally: true }, ctx())).rejects.toThrow("real group_id")
    await expect(tools.createExpense.handler({ ...base, group_id: 1 }, ctx())).rejects.toThrow("split_equally=true")
    await expect(
      tools.createExpense.handler({ ...base, group_id: 1, split_equally: true, users: [{ user_id: 1, paid_share: "1", owed_share: "1" }] }, ctx()),
    ).rejects.toThrow("mutually exclusive")
    await expect(tools.createExpense.handler({ ...base, cost: "1.234", group_id: 1, split_equally: true }, ctx())).rejects.toThrow("cost")
    await expect(tools.createExpense.handler({ ...base, group_id: 1, split_equally: true, repeat_interval: "daily" }, ctx())).rejects.toThrow("repeat_interval")
    expect(requests.length).toBe(1)
  })

  it("expenses: update sends only changed fields; get/delete/restore paths", async () => {
    responseQueue = Array.from({ length: 4 }, () => okJson({ success: true, expenses: [], errors: {} }))
    await tools.updateExpense.handler({ id: 8, description: "New" }, ctx())
    expect(new URL(requests[0].url).pathname).toBe("/api/v3.0/update_expense/8")
    expect(body()).toEqual({ description: "New" })
    await tools.getExpense.handler({ id: 8 }, ctx())
    await tools.deleteExpense.handler({ id: 8 }, ctx())
    await tools.restoreExpense.handler({ id: 8 }, ctx())
    expect(requests.slice(1).map((r) => new URL(r.url).pathname.replace("/api/v3.0", ""))).toEqual([
      "/get_expense/8",
      "/delete_expense/8",
      "/undelete_expense/8",
    ])
    await expect(tools.updateExpense.handler({ id: 8 }, ctx())).rejects.toThrow("at least one field")
  })

  it("comments: get (query) / create / delete", async () => {
    responseQueue = Array.from({ length: 3 }, () => okJson({ comments: [], comment: {} }))
    await tools.getComments.handler({ expense_id: 5 }, ctx())
    await tools.createComment.handler({ expense_id: 5, content: "hello" }, ctx())
    await tools.deleteComment.handler({ id: 77 }, ctx())
    expect(requests[0].url).toBe("https://secure.splitwise.com/api/v3.0/get_comments?expense_id=5")
    expect(JSON.parse(String(requests[1].init.body))).toEqual({ expense_id: 5, content: "hello" })
    expect(new URL(requests[2].url).pathname).toBe("/api/v3.0/delete_comment/77")
    await expect(tools.createComment.handler({ expense_id: 5 }, ctx())).rejects.toThrow("content is required")
  })

  it("notifications / currencies / categories", async () => {
    responseQueue = Array.from({ length: 3 }, () => okJson({ notifications: [], currencies: [], categories: [] }))
    await tools.getNotifications.handler({ updated_after: "2026-01-01T00:00:00Z", limit: 5 }, ctx())
    await tools.getCurrencies.handler({}, ctx())
    await tools.getCategories.handler({}, ctx())
    expect(requests[0].url).toBe(
      "https://secure.splitwise.com/api/v3.0/get_notifications?updated_after=2026-01-01T00%3A00%3A00Z&limit=5",
    )
    expect(requests[1].url).toEndWith("/get_currencies")
    expect(requests[2].url).toEndWith("/get_categories")
  })
})
