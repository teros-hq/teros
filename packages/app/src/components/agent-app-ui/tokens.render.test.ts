/**
 * AAUI-REQ-5: the theme Teros sends is the Teros Design System, in the shape
 * the protocol accepts.
 * Spec: docs/specs/agent-apps/20261211_agent-app-ui.md
 */
import { describe, expect, it } from "vitest"
import { surface } from "../mca/primitives/colors"
import { terosUiTokens } from "./tokens"

// The kit 1.1 roles and steps of agentapps IFACE 2.3.0 (UI_EXTENDED_* of @agentapps/protocol).
const ROLES = ["textSecondary", "accent", "surfaceNested", "wash", "selected", "info", "warningText", "dangerText"] as const
const STEPS = ["display", "lead", "subtitle", "label", "code"] as const
const lightTokens = surface.light
const darkTokens = surface.dark

describe("AAUI-REQ-5 — Teros Design System tokens", () => {
  it("[AAUI-AC-12] carry every extended role, DS step and weight 400", () => {
    for (const [palette, scheme] of [
      [lightTokens, "light"],
      [darkTokens, "dark"],
    ] as const) {
      const face = { family: "Geist", url: "data:font/woff2;base64,AAAA" }
      const tokens = terosUiTokens(palette, scheme, [face])
      expect(tokens.version).toBe(1)
      expect(tokens.scheme).toBe(scheme)
      expect(tokens.fontFaces).toEqual([face])
      for (const role of ROLES) expect(tokens.colors[role]).toBeTruthy()
      for (const step of STEPS) expect(tokens.typography[step]).toBeTruthy()
      expect(tokens.typography.label).toMatchObject({ textTransform: "uppercase", fontSize: 10 })
      for (const style of Object.values(tokens.typography)) expect(style?.fontWeight).toBe("400")
    }
  })

  it("[AAUI-AC-12] without fonts loaded, no font faces are sent", () => {
    expect(terosUiTokens(lightTokens).fontFaces).toBeUndefined()
  })
})
