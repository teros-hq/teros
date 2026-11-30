import { describe, expect, it } from "bun:test"
import type { WsHandler, WsHandlerContext } from "@teros/shared"
import { isCloudEdition, NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import { HandlerError } from "../../ws-framework/WsRouter"
import { register as registerAdmin } from "./admin"
import { register as registerAdminApi } from "./admin-api"
import { register as registerFeatureFlags } from "./feature-flag"
import { CLOUD_ONLY_ACTIONS, cloudOnlyHandler, withCloudOnlyGate } from "./edition-gate"

const ctx = { userId: "u1", sessionId: "s1", ip: "127.0.0.1" } as WsHandlerContext
const ok: WsHandler<any, any> = async () => ({ ok: true })

function fakeRouter() {
  const handlers = new Map<string, WsHandler<any, any>>()
  return {
    handlers,
    register(action: string, handler: WsHandler<any, any>) {
      handlers.set(action, handler)
    },
    has(action: string) {
      return handlers.has(action)
    },
  }
}

describe("cloudOnlyHandler", () => {
  it("refuses on self-hosted with the edition error code", async () => {
    const gated = cloudOnlyHandler("admin.list-billing-teams", ok, () => false)
    const error = await gated(ctx, {}).catch((e) => e)
    expect(error).toBeInstanceOf(HandlerError)
    expect(error.code).toBe(NOT_AVAILABLE_IN_EDITION)
  })

  it("runs the handler on cloud", async () => {
    const gated = cloudOnlyHandler("admin.list-billing-teams", ok, () => true)
    expect(await gated(ctx, {})).toEqual({ ok: true })
  })
})

describe("withCloudOnlyGate", () => {
  it("wraps only the listed actions and leaves the rest untouched", async () => {
    const base = fakeRouter()
    const router = withCloudOnlyGate(base, () => false)
    router.register("admin.list-billing-teams", ok)
    router.register("admin.list-users", ok)
    expect(router.has("admin.list-users")).toBe(true)
    expect(base.handlers.get("admin.list-users")).toBe(ok)
    const error = await base.handlers.get("admin.list-billing-teams")!(ctx, {}).catch((e) => e)
    expect(error.code).toBe(NOT_AVAILABLE_IN_EDITION)
  })

  it("on cloud every listed action still answers", async () => {
    const base = fakeRouter()
    const router = withCloudOnlyGate(base, () => true)
    for (const action of CLOUD_ONLY_ACTIONS) router.register(action, ok)
    for (const action of CLOUD_ONLY_ACTIONS) {
      expect(await base.handlers.get(action)!(ctx, {})).toEqual({ ok: true })
    }
  })

  it("keeps Users, Agent cores, Apps and Feature flags handlers open on self-hosted", () => {
    for (const action of [
      "admin.list-users",
      "admin.get-user",
      "admin.update-user-role",
      "admin.update-billing-subscription",
      "admin.list-plans",
      "admin.get-billing-audit",
      "admin-api.agent-cores-list",
      "admin-api.apps-list",
      "admin-api.feature-flags-list",
      "admin-api.channel-token-budget",
    ]) {
      expect(CLOUD_ONLY_ACTIONS.has(action)).toBe(false)
    }
  })
})

describe("the real admin domains on self-hosted", () => {
  it("register every cloud-only action and each one refuses", async () => {
    if (isCloudEdition()) return
    const base = fakeRouter()
    const db: any = { collection: () => ({}) }
    registerAdmin(base as any, { db } as any)
    registerFeatureFlags(base as any, { db, featureFlagService: {} as any })
    registerAdminApi(
      base as any,
      {
        db,
        mcaService: {} as any,
        agentUsageHealthDeps: {} as any,
        featureFlagService: {} as any,
      } as any,
    )
    for (const action of CLOUD_ONLY_ACTIONS) {
      const handler = base.handlers.get(action)
      expect(handler).toBeDefined()
      const error = await handler!(ctx, {}).catch((e) => e)
      expect(error.code).toBe(NOT_AVAILABLE_IN_EDITION)
    }
    expect(base.handlers.has("admin.list-users")).toBe(true)
  })
})
