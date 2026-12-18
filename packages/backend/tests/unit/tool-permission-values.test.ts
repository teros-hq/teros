/**
 * TPV — only allow, ask and forbid are stored when all of an app's
 * permissions are replaced, and an unknown stored value resolves to forbid.
 *
 * Before TPV, `{ tools: { bash: "deny" } }` was stored as sent and the
 * execution gate, which only stops 'forbid' and 'ask', ran `bash` (F-19).
 */

import { describe, expect, it, mock } from "bun:test"
import { createUpdatePermissionsHandler } from "../../src/handlers/domains/app/update-permissions"
import { createPermissionCommands } from "../../src/handlers/websocket/permission-commands"
import { getEffectiveToolPermission, getToolPermission } from "../../src/types/permissions"

const OWNER = "user_owner"
const APP = {
  appId: "app_1",
  mcaId: "mca.teros.bash",
  ownerId: OWNER,
  permissions: { defaultPermission: "ask", tools: {} },
}

/** An McaService stand-in where the caller owns the app. */
function fakeMcaService() {
  return {
    getApp: mock(async () => APP),
    canManageApp: mock(async () => true),
    updateAppPermissions: mock(async (_appId: string, permissions: unknown) => ({
      ...APP,
      permissions,
    })),
    getMcaFromCatalog: mock(async () => ({ tools: ["bash", "a", "b", "c"] })),
  }
}

describe("[TPV-AC-1] app.update-permissions rejects unknown per-tool values", () => {
  const ctx = { userId: OWNER } as any

  for (const [label, tools] of [
    ["an unknown value", { bash: "deny" }],
    ["tools that is not an object", "allow"],
    ["a null value", { a: "allow", b: null }],
  ] as const) {
    it(`[TPV-AC-1] throws INVALID_PERMISSIONS and stores nothing for ${label}`, async () => {
      const mcaService = fakeMcaService()
      const handler = createUpdatePermissionsHandler(mcaService as any, null)
      await expect(
        handler(ctx, { appId: "app_1", permissions: { defaultPermission: "ask", tools } }),
      ).rejects.toMatchObject({ code: "INVALID_PERMISSIONS" })
      expect(mcaService.updateAppPermissions).not.toHaveBeenCalled()
    })
  }

  it("[TPV-AC-1] stores allow, ask and forbid", async () => {
    const mcaService = fakeMcaService()
    const handler = createUpdatePermissionsHandler(mcaService as any, null)
    const tools = { a: "allow", b: "ask", c: "forbid" }
    const result = await handler(ctx, {
      appId: "app_1",
      permissions: { defaultPermission: "ask", tools },
    })
    expect(mcaService.updateAppPermissions).toHaveBeenCalledWith("app_1", {
      defaultPermission: "ask",
      tools,
    })
    expect(result).toMatchObject({ success: true, appId: "app_1" })
  })
})

describe("[TPV-AC-2] update_app_permissions over WebSocket rejects unknown per-tool values", () => {
  it("[TPV-AC-2] sends INVALID_PERMISSIONS and stores nothing", async () => {
    const mcaService = fakeMcaService()
    const sendError = mock(() => {})
    const sendMessage = mock(() => {})
    const commands = createPermissionCommands({
      mcaService: mcaService as any,
      sendError,
      sendMessage,
    })
    await commands.handleUpdateAppPermissions({} as any, OWNER, {
      appId: "app_1",
      permissions: { defaultPermission: "ask", tools: { bash: "deny" } as any },
    })
    expect(sendError).toHaveBeenCalledWith({}, "INVALID_PERMISSIONS", expect.any(String))
    expect(mcaService.updateAppPermissions).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it("[TPV-AC-2] still stores valid values", async () => {
    const mcaService = fakeMcaService()
    const sendError = mock(() => {})
    const sendMessage = mock(() => {})
    const commands = createPermissionCommands({
      mcaService: mcaService as any,
      sendError,
      sendMessage,
    })
    await commands.handleUpdateAppPermissions({} as any, OWNER, {
      appId: "app_1",
      permissions: { defaultPermission: "ask", tools: { bash: "forbid" } },
    })
    expect(sendError).not.toHaveBeenCalled()
    expect(mcaService.updateAppPermissions).toHaveBeenCalledTimes(1)
  })
})

describe("[TPV-AC-3] an unknown stored value resolves to forbid", () => {
  const stored = (defaultPermission: unknown, tools: Record<string, unknown> = {}) =>
    ({ permissions: { defaultPermission, tools } }) as any

  it("[TPV-AC-3] an unknown per-tool value is forbid, in the gate and the view", () => {
    const app = stored("allow", { bash: "deny" })
    expect(getToolPermission(app, "bash")).toBe("forbid")
    expect(getEffectiveToolPermission(app, "bash")).toBe("forbid")
  })

  it("[TPV-AC-3] an unknown stored default is forbid for a tool without its own value", () => {
    expect(getToolPermission(stored("deny"), "bash")).toBe("forbid")
  })

  it("[TPV-AC-3] missing values keep today's resolution", () => {
    expect(getToolPermission({}, "bash")).toBe("ask")
    expect(getToolPermission(stored(undefined), "bash")).toBe("ask")
    expect(getToolPermission(stored("allow"), "bash")).toBe("allow")
    expect(getToolPermission(stored("allow", { bash: "ask" }), "bash")).toBe("ask")
  })
})
