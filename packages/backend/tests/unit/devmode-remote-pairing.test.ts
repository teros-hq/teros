import { describe, expect, it } from "bun:test"
import { REMOTE_DEVICE_KEY_SECRET, REMOTE_MCA_ID } from "@teros/shared"
import {
  DEVMODE_REMOTE_APP_NAME,
  DEVMODE_REMOTE_CONTEXT,
  type DevmodeRemoteDeps,
  type DevmodeRemotePairing,
  startDevmodeRemotePairing,
  syncDevmodeRemote,
} from "../../src/services/devmode/remote-pairing"

const ADMIN = { userId: "u_admin", role: "super", privateWorkspaceId: "ws_private" }
const ON = {
  TEROS_DEVMODE: "1",
  DEVMODE_STATE_DIR: "/nonexistent",
  TEROS_DEVMODE_ADMIN: "Admin@x.io",
}

function world(opts: { env?: NodeJS.ProcessEnv; key?: string | null; nameTaken?: boolean } = {}) {
  const calls: string[] = []
  const pairings: DevmodeRemotePairing[] = []
  const apps = new Map<
    string,
    { appId: string; name: string; workspaceId: string; context?: string }
  >()
  const creds = new Map<string, Record<string, string>>()
  let n = 0
  const deps: DevmodeRemoteDeps = {
    env: opts.env ?? ON,
    readKey: () => (opts.key === undefined ? "key-1" : opts.key),
    pairings: {
      list: async () => pairings.map((p) => ({ ...p })),
      insert: async (p) => void pairings.push(p),
      remove: async (appId) => {
        const i = pairings.findIndex((p) => p.appId === appId)
        if (i >= 0) pairings.splice(i, 1)
      },
    },
    findUserByEmail: async (email) => (email.toLowerCase() === "admin@x.io" ? ADMIN : null),
    apps: {
      getApp: async (appId) => apps.get(appId) ?? null,
      createWorkspaceApp: async (workspaceId, mcaId, name, userId) => {
        if (name === DEVMODE_REMOTE_APP_NAME && opts.nameTaken) {
          throw new Error(`App name "${name}" is already in use in this workspace`)
        }
        const appId = `app_${++n}`
        apps.set(appId, { appId, name: name || "teros-remote", workspaceId })
        calls.push(`create ${mcaId} ${workspaceId} ${name || "(default)"} by ${userId}`)
        return { appId }
      },
      deleteApp: async (appId) => {
        apps.delete(appId)
        calls.push(`delete ${appId}`)
        return { success: true }
      },
      grantAccessToUserSuperagents: async (userId, appId) =>
        void calls.push(`grant ${appId} to ${userId}'s agents`),
      updateAppContext: async (appId, userId, context) => {
        const app = apps.get(appId)
        if (!app) return { success: false, error: "App not found" }
        app.context = context
        calls.push(`instructions for ${appId} by ${userId}`)
        return { success: true }
      },
    },
    credentials: {
      get: async (userId, appId) => creds.get(`${userId}/${appId}`),
      merge: async (userId, appId, mcaId, patch) => {
        creds.set(`${userId}/${appId}`, { ...creds.get(`${userId}/${appId}`), ...patch })
        calls.push(`store key for ${appId} (${mcaId})`)
      },
      revoke: async (userId, appId) => {
        creds.delete(`${userId}/${appId}`)
        calls.push(`revoke ${appId}`)
      },
    },
  }
  return { deps, calls, pairings, apps, creds }
}

describe("syncDevmodeRemote", () => {
  it("[DEVM-AC-25] installs Teros Remote in the admin's Private workspace with the daemon's key and gives the admin's agents access", async () => {
    const w = world()
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect(w.calls).toEqual([
      `create ${REMOTE_MCA_ID} ws_private ${DEVMODE_REMOTE_APP_NAME} by u_admin`,
      `store key for app_1 (${REMOTE_MCA_ID})`,
      "instructions for app_1 by u_admin",
      "grant app_1 to u_admin's agents",
    ])
    expect(w.creds.get("u_admin/app_1")).toEqual({ [REMOTE_DEVICE_KEY_SECRET]: "key-1" })
    expect(w.pairings).toEqual([
      expect.objectContaining({ appId: "app_1", workspaceId: "ws_private", userId: "u_admin" }),
    ])
  })

  it("[DEVM-AC-25] is idempotent: a second start changes nothing but the grant", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    w.calls.length = 0
    expect(await syncDevmodeRemote(w.deps)).toBe("already-paired")
    expect(w.calls).toEqual(["grant app_1 to u_admin's agents"])
  })

  it("[DEVM-AC-28] the install's app instructions tell its agents they work on Teros, where the map is, how to reload and what rolls back", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    const context = w.apps.get("app_1")?.context ?? ""
    expect(context).toBe(DEVMODE_REMOTE_CONTEXT)
    expect(context).toContain("source code of this Teros install")
    expect(context).toContain("CODEBASE.md")
    expect(context).toContain("Teros Admin")
    expect(context).toContain("teros-failed/")
    expect(context).toContain("container agent")
  })

  it("[DEVM-AC-28] the instructions say Teros Remote runs in a container, not on the person's computer", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    const context = w.apps.get("app_1")?.context ?? ""
    expect(context).toContain("not on the person's computer")
    expect(context).toContain("host.docker.internal")
  })

  it("[DEVM-AC-28] puts the instructions back when they were edited, without a new app", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    const app = w.apps.get("app_1")
    if (app) app.context = "edited by hand"
    w.calls.length = 0
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect(w.calls).toEqual([
      "instructions for app_1 by u_admin",
      "grant app_1 to u_admin's agents",
    ])
    expect(w.apps.get("app_1")?.context).toBe(DEVMODE_REMOTE_CONTEXT)
  })

  it("[DEVM-AC-28] with Developer Mode off no agent keeps the instructions: they go with the app", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    w.deps.env = { TEROS_DEVMODE_ADMIN: "admin@x.io" }
    await syncDevmodeRemote(w.deps)
    expect(w.apps.size).toBe(0)
  })

  it("stores a new key on the same app when the daemon's key changed", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    w.deps.readKey = () => "key-2"
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect(w.apps.size).toBe(1)
    expect(w.creds.get("u_admin/app_1")).toEqual({ [REMOTE_DEVICE_KEY_SECRET]: "key-2" })
  })

  it("waits, changing nothing, until the Teros Remote service has handed the key over", async () => {
    const w = world({ key: null })
    expect(await syncDevmodeRemote(w.deps)).toBe("waiting-for-key")
    expect(w.calls).toEqual([])
  })

  it("installs nothing when TEROS_DEVMODE_ADMIN does not name an admin", async () => {
    for (const env of [
      { ...ON, TEROS_DEVMODE_ADMIN: "" },
      { ...ON, TEROS_DEVMODE_ADMIN: "nobody@x.io" },
    ]) {
      const w = world({ env })
      expect(await syncDevmodeRemote(w.deps)).toBe("no-admin")
      expect(w.calls).toEqual([])
    }
  })

  it("installs nothing for a TEROS_DEVMODE_ADMIN that is not an admin", async () => {
    for (const role of ["user", undefined]) {
      const w = world()
      w.deps.findUserByEmail = async () => ({ ...ADMIN, role })
      expect(await syncDevmodeRemote(w.deps)).toBe("no-admin")
      expect(w.calls).toEqual([])
    }
  })

  it("installs nothing outside Developer Mode", async () => {
    for (const env of [{ TEROS_DEVMODE_ADMIN: "admin@x.io" }, { ...ON, TEROS_DEVMODE: "0" }]) {
      const w = world({ env })
      expect(await syncDevmodeRemote(w.deps)).toBe("off")
      expect(w.calls).toEqual([])
    }
  })

  it("installs only in the admin's own Private workspace and drops an install anywhere else", async () => {
    const w = world()
    for (const [appId, workspaceId, userId] of [
      ["app_other", "ws_other", "u_other"],
      ["app_shared", "ws_shared", "u_admin"],
      ["app_by_other", "ws_private", "u_other"],
    ]) {
      w.apps.set(appId, { appId, name: DEVMODE_REMOTE_APP_NAME, workspaceId })
      w.pairings.push({ appId, workspaceId, userId, createdAt: "" })
    }
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect(w.calls.filter((c) => c.startsWith("create "))).toEqual([
      `create ${REMOTE_MCA_ID} ws_private ${DEVMODE_REMOTE_APP_NAME} by u_admin`,
    ])
    expect([...w.apps.values()].map((a) => a.workspaceId)).toEqual(["ws_private"])
    expect(w.pairings.map((p) => [p.workspaceId, p.userId])).toEqual([["ws_private", "u_admin"]])
  })

  it("uses the default app name when teros-source is taken", async () => {
    const w = world({ nameTaken: true })
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect(w.calls[0]).toBe(`create ${REMOTE_MCA_ID} ws_private (default) by u_admin`)
  })

  it("[DEVM-AC-25] with Developer Mode off, removes the app, its key and the record", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    w.calls.length = 0
    w.deps.env = { TEROS_DEVMODE_ADMIN: "admin@x.io" }
    expect(await syncDevmodeRemote(w.deps)).toBe("removed")
    expect(w.calls).toEqual(["revoke app_1", "delete app_1"])
    expect(w.pairings).toEqual([])
    expect(w.apps.size).toBe(0)
    expect(await syncDevmodeRemote(w.deps)).toBe("off")
  })

  it("re-creates the app when the person uninstalled it", async () => {
    const w = world()
    await syncDevmodeRemote(w.deps)
    w.apps.delete("app_1")
    expect(await syncDevmodeRemote(w.deps)).toBe("paired")
    expect([...w.apps.keys()]).toEqual(["app_2"])
    expect(w.pairings.map((p) => p.appId)).toEqual(["app_2"])
  })
})

describe("startDevmodeRemotePairing", () => {
  it("[DEVM-AC-25] pairs once the admin the installer created has signed in and has a Private workspace", async () => {
    const w = world()
    let signedIn = false
    w.deps.findUserByEmail = async (email) =>
      email.toLowerCase() === "admin@x.io"
        ? { ...ADMIN, privateWorkspaceId: signedIn ? ADMIN.privateWorkspaceId : undefined }
        : null
    const run = startDevmodeRemotePairing(w.deps, 5)
    await new Promise((r) => setTimeout(r, 20))
    expect(w.pairings).toEqual([])
    signedIn = true
    await new Promise((r) => setTimeout(r, 30))
    run.stop()
    expect(w.pairings.map((p) => p.workspaceId)).toEqual(["ws_private"])
  })
})
