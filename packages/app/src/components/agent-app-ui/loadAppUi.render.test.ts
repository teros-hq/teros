/**
 * AAUI-REQ-4: a build is mounted only when it matches the manifest's integrity.
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { describe, expect, it, vi } from "vitest"

const client = vi.hoisted(() => ({ app: {} as Record<string, unknown> }))
vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => client }))

import { sha384 } from "@agentapps/ui-runtime-web"
import { bridgeTools, loadAppUi, verifiedBuild, webEntryPath } from "./loadAppUi"

async function bundle(build: string, served = build) {
  const integrityJson = JSON.stringify({ version: 1, algorithm: "sha384", files: { "web/index.js": await sha384(build) } })
  return {
    ui: {
      kit: "^1.0.0",
      bridge: [1],
      integrity: await sha384(integrityJson),
      artifacts: { web: { path: "ui/web", entry: "index.js" } },
    },
    files: { "integrity.json": integrityJson, "web/index.js": served },
  }
}

describe("AAUI-REQ-4 — integrity", () => {
  it("[AAUI-AC-4] the web entry is ui/web + index.js → web/index.js", () => {
    expect(webEntryPath({ artifacts: { web: { path: "ui/web", entry: "index.js" } } } as any)).toBe("web/index.js")
  })

  it("[AAUI-AC-4] a build that matches is returned", async () => {
    expect(await verifiedBuild(await bundle("console.log(1)"))).toBe("console.log(1)")
  })

  it("[AAUI-AC-4] a build that does not match its hash is refused", async () => {
    await expect(verifiedBuild(await bundle("console.log(1)", "console.log(2)"))).rejects.toThrow(/does not match/)
  })

  it("[AAUI-AC-4] a list that does not match the manifest is refused", async () => {
    const b = await bundle("x")
    b.ui.integrity = "sha384-nope"
    await expect(verifiedBuild(b)).rejects.toThrow(/integrity.json/)
  })
})

describe("AAUI-REQ-3 — the UI's own tool list", () => {
  it("[AAUI-AC-14] asks for the UI's list and hands the bridge every tool with its visibility", async () => {
    const b = await bundle("x")
    const listTools = vi.fn(async () => ({
      appId: "app_cos",
      status: "standby",
      tools: [
        { name: "log-idea", fullName: "company-os_log-idea", description: "", inputSchema: {}, visibility: ["model", "app"] },
        { name: "decide-idea", fullName: "company-os_decide-idea", description: "", inputSchema: {}, visibility: ["app"] },
        { name: "score-run", fullName: "company-os_score-run", description: "", inputSchema: {}, visibility: ["model"] },
        { name: "list-runs", fullName: "company-os_list-runs", description: "", inputSchema: {}, annotations: { readOnlyHint: true } },
      ],
    }))
    client.app = {
      getUi: async () => ({ name: "company-os", workspaceId: "work_1", ...b }),
      listTools,
    }
    const app = await loadAppUi("app_cos")
    expect(listTools).toHaveBeenCalledWith("app_cos", undefined, { forUi: true })
    expect(app?.tools).toEqual([
      { name: "log-idea", visibility: ["model", "app"] },
      { name: "decide-idea", visibility: ["app"] },
      { name: "score-run", visibility: ["model"] },
      { name: "list-runs", annotations: { readOnlyHint: true } },
    ])
  })

  it("[AAUI-AC-14] a tool without visibility keeps none", () => {
    expect(bridgeTools([{ name: "t", fullName: "a_t", description: "", inputSchema: {} }])).toEqual([{ name: "t" }])
  })
})
