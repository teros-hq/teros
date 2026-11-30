import { describe, expect, it } from "bun:test"
import type { WsHandler, WsHandlerContext } from "@teros/shared"
import { requireSystemAdmin } from "../../src/auth/auth-helpers"
import { register } from "../../src/handlers/domains/setup"

const ctx = { userId: "u1", sessionId: "s1", ip: "127.0.0.1" } as WsHandlerContext

function mount(role: string | undefined) {
  const handlers = new Map<string, WsHandler<any, any>>()
  const statusCalls: boolean[] = []
  register({ register: (action: string, handler: WsHandler<any, any>) => handlers.set(action, handler) } as any, {
    db: {} as any,
    setupService: {
      status: async (_userId: string, isAdmin: boolean) => {
        statusCalls.push(isAdmin)
        return { ok: true }
      },
      save: async () => undefined,
    } as any,
    userService: { getByUserId: async () => (role ? { role } : null) } as any,
    isCloud: () => false,
  })
  return { handlers, statusCalls }
}

function dbWith(role: string | undefined) {
  return { collection: () => ({ findOne: async () => (role ? { role } : null) }) } as any
}

describe("setup handlers use the system admin check of auth-helpers", () => {
  for (const role of ["user", "member", "Admin", undefined]) {
    it(`refuses ${role ?? "an unknown user"} exactly as requireSystemAdmin does`, async () => {
      const expected = await requireSystemAdmin(dbWith(role), "u1").catch((e) => e)
      const got = await mount(role).handlers.get("setup.save")!(ctx, { id: "memory", values: {} }).catch((e) => e)
      expect(got.code).toBe("FORBIDDEN")
      expect(got.code).toBe(expected.code)
      expect(got.message).toBe(expected.message)
    })
  }

  for (const role of ["admin", "super"]) {
    it(`lets ${role} through and reports it as admin in setup.status`, async () => {
      expect(await requireSystemAdmin(dbWith(role), "u1")).toBeUndefined()
      const { handlers, statusCalls } = mount(role)
      expect(await handlers.get("setup.save")!(ctx, { id: "memory", values: {} })).toEqual({ ok: true })
      await handlers.get("setup.status")!(ctx, {})
      expect(statusCalls).toEqual([true, true])
    })
  }

  it("setup.status reports a member as not admin", async () => {
    const { handlers, statusCalls } = mount("user")
    await handlers.get("setup.status")!(ctx, {})
    expect(statusCalls).toEqual([false])
  })
})
