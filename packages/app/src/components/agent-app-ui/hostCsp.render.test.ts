/**
 * AAUI-REQ-9: Teros's own origin is added to a surface's images, nothing else.
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { describe, expect, it } from "vitest"
import { surfaceCsp } from "@agentapps/ui-runtime-web"
import { hostSurfaceCsp } from "./hostCsp"

describe("AAUI-REQ-9 — Teros images in an App's surface", () => {
  it("[AAUI-AC-11] adds Teros's origin to the images and keeps the manifest's", () => {
    expect(hostSurfaceCsp({ connectDomains: ["https://api.x"], resourceDomains: ["https://cdn.x"] }, "https://backend.example.test/path")).toEqual({
      connectDomains: ["https://api.x"],
      resourceDomains: ["https://cdn.x", "https://backend.example.test"],
    })
    expect(hostSurfaceCsp(undefined, "http://localhost:10101")).toEqual({ resourceDomains: ["http://localhost:10101"] })
  })

  it("[AAUI-AC-11] reaches img-src only: scripts and connections stay closed to Teros", () => {
    const policy = surfaceCsp(hostSurfaceCsp(undefined, "http://localhost:10101"))
    expect(policy).toContain("img-src data: blob: http://localhost:10101")
    expect(policy).toContain("connect-src 'none'")
    expect(policy).not.toMatch(/script-src[^;]*localhost/)
  })

  it("[AAUI-AC-11] with no usable Teros address the manifest's CSP is unchanged", () => {
    const csp = { resourceDomains: ["https://cdn.x"] }
    expect(hostSurfaceCsp(csp, "")).toBe(csp)
    expect(hostSurfaceCsp(csp, "not a url")).toBe(csp)
  })
})
