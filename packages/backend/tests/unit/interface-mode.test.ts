/**
 * Interface mode (FOCUS): stored on the user, `advanced` for every
 * account until the person chooses Focus, read and written by profile.
 */

import { describe, expect, it } from "bun:test"
import type { WsHandlerContext } from "@teros/shared"
import { UserService } from "../../src/auth/user-service"
import { createGetProfileHandler } from "../../src/handlers/domains/profile/get"
import { createUpdateProfileHandler } from "../../src/handlers/domains/profile/update"
import migration from "../../src/migrations/20261213_001_interface_mode"
import { InMemoryDb } from "./_in-memory-db"

const ctx = (userId: string) => ({ userId, connectionId: "c", sessionId: "s" }) as WsHandlerContext

async function newUser(db: InMemoryDb) {
  const svc = new UserService(db as any)
  const user = await svc.createUser({ email: "ana@example.com", displayName: "Ana" })
  return { svc, user }
}

describe("interface mode", () => {
  it("[FOCUS-AC-1] a new user starts in advanced", async () => {
    const db = new InMemoryDb()
    const { user } = await newUser(db)
    const stored = await db.collection("users").findOne({ userId: user.userId })
    expect(stored!.profile.interfaceMode).toBe("advanced")
  })

  it("[FOCUS-AC-1] the migration leaves existing users in advanced and keeps a stored mode", async () => {
    const db = new InMemoryDb()
    const users = db.collection("users")
    await users.insertOne({ userId: "u_old", profile: { displayName: "Old", email: "o@x.y" } })
    await users.insertOne({ userId: "u_new", profile: { displayName: "New", email: "n@x.y", interfaceMode: "focus" } })

    await migration.up(db as any)
    await migration.up(db as any) // idempotent

    expect((await users.findOne({ userId: "u_old" }))!.profile.interfaceMode).toBe("advanced")
    expect((await users.findOne({ userId: "u_new" }))!.profile.interfaceMode).toBe("focus")
  })

  it("[FOCUS-AC-2] profile.update stores and returns it, profile.get reads it, anything else is rejected", async () => {
    const db = new InMemoryDb()
    const { svc, user } = await newUser(db)
    const update = createUpdateProfileHandler(svc)
    const get = createGetProfileHandler(svc)

    expect((await update(ctx(user.userId), { interfaceMode: "focus" })).interfaceMode).toBe("focus")
    expect((await get(ctx(user.userId))).interfaceMode).toBe("focus")

    for (const bad of ["simple", true, null]) {
      await expect(update(ctx(user.userId), { interfaceMode: bad })).rejects.toMatchObject({ code: "INVALID_UPDATE" })
    }
    expect((await get(ctx(user.userId))).interfaceMode).toBe("focus")
  })
})
