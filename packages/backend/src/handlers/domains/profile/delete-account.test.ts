import { describe, expect, test } from "bun:test"
import type { Db } from "mongodb"
import { isLastActiveAdmin } from "./delete-account"

type Row = { userId: string; role: string; status?: string }

function install(list: Row[]) {
  const rows = list.map((u) => ({ status: "active", ...u }))
  const db = {
    collection: () => ({ findOne: async (q: { userId: string }) => rows.find((u) => u.userId === q.userId) ?? null }),
  } as unknown as Db
  const svc = {
    countUsers: async (o: { status?: string; role?: string; excludeUserIds?: string[] } = {}) =>
      rows.filter(
        (u) =>
          (!o.status || u.status === o.status) &&
          (!o.role || u.role === o.role) &&
          !(o.excludeUserIds ?? []).includes(u.userId),
      ).length,
  }
  return { db, svc }
}

describe("isLastActiveAdmin", () => {
  test("the only admin is the last one", async () => {
    const { db, svc } = install([{ userId: "a", role: "super" }])
    expect(await isLastActiveAdmin(db, svc, "a")).toBe(true)
  })

  test("another active admin means the account can go", async () => {
    const { db, svc } = install([
      { userId: "a", role: "super" },
      { userId: "b", role: "admin" },
    ])
    expect(await isLastActiveAdmin(db, svc, "a")).toBe(false)
  })

  test("a suspended admin does not count as another admin", async () => {
    const { db, svc } = install([
      { userId: "a", role: "admin" },
      { userId: "b", role: "admin", status: "suspended" },
    ])
    expect(await isLastActiveAdmin(db, svc, "a")).toBe(true)
  })

  test("an admin beyond the first 500 users still counts", async () => {
    const many: Row[] = Array.from({ length: 600 }, (_, i) => ({ userId: `u${i}`, role: "user" }))
    const { db, svc } = install([{ userId: "a", role: "super" }, ...many, { userId: "late", role: "admin" }])
    expect(await isLastActiveAdmin(db, svc, "a")).toBe(false)
  })

  test("normal users are never blocked", async () => {
    const { db, svc } = install([
      { userId: "a", role: "super" },
      { userId: "u", role: "user" },
    ])
    expect(await isLastActiveAdmin(db, svc, "u")).toBe(false)
  })
})
