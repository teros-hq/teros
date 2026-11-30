import { describe, expect, it } from "bun:test"
import { NOT_AVAILABLE_IN_EDITION, type WsHandler, type WsHandlerContext } from "@teros/shared"
import { register, SETUP_ACTIONS } from "./index"

const ctx = { userId: "u1", sessionId: "s1", ip: "127.0.0.1" } as WsHandlerContext

function mount(isCloud: boolean) {
  const handlers = new Map<string, WsHandler<any, any>>()
  const calls: string[] = []
  const setupService = {
    status: async () => {
      calls.push("status")
      return { ok: true }
    },
    test: async () => {
      calls.push("test")
      return { ok: true, message: "ok" }
    },
    save: async () => {
      calls.push("save")
    },
    clear: async () => {
      calls.push("clear")
    },
  } as any
  register({ register: (action: string, handler: WsHandler<any, any>) => handlers.set(action, handler) } as any, {
    db: {} as any,
    setupService,
    userService: { getByUserId: async () => ({ role: "admin" }) } as any,
    isCloud: () => isCloud,
  })
  return { handlers, calls }
}

describe("setup.* per edition", () => {
  it("registers every setup action", () => {
    expect([...mount(false).handlers.keys()].sort()).toEqual([...SETUP_ACTIONS].sort())
  })

  it("refuses every setup action on cloud before touching the service", async () => {
    const { handlers, calls } = mount(true)
    for (const action of SETUP_ACTIONS) {
      const error = await handlers.get(action)!(ctx, { id: "memory", values: {} }).catch((e) => e)
      expect(error.code).toBe(NOT_AVAILABLE_IN_EDITION)
    }
    expect(calls).toEqual([])
  })

  it("answers on self-hosted", async () => {
    const { handlers, calls } = mount(false)
    expect(await handlers.get("setup.status")!(ctx, {})).toEqual({ ok: true })
    expect(await handlers.get("setup.test")!(ctx, { id: "memory", values: {} })).toEqual({ ok: true, message: "ok" })
    expect(calls).toEqual(["status", "test"])
  })
})
