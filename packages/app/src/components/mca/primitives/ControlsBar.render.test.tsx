import { render, screen } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { describe, expect, it, vi } from "vitest"
import config from "../../../../tamagui.config"
import i18n from "../../../i18n"
import { PermissionContext } from "../types"
import { ControlsBar, shouldStackPills } from "./ControlsBar"

// withPermissionSupport.render.test.tsx already covers the happy path (the HOC
// mounts ControlsBar on pending_permission, it shows Allow/Deny, and the buttons
// fire onGrant/onDeny). This pins the other half — the TER-369 fail-loud guard:
// mounted without a PermissionContext, ControlsBar must THROW in dev instead of
// silently rendering nothing. Silent render is the TER-369 incident itself — the
// approval UI disappears and the tool auto-denies after 60s.
describe("ControlsBar — fail-loud guard (TER-369)", () => {
  it("throws in dev when mounted without a PermissionContext above it", () => {
    expect(() =>
      render(
        <TamaguiProvider config={config} defaultTheme="dark">
          <ControlsBar permissionRequestId="pr_1" appId="app_1" toolName="files-read" />
        </TamaguiProvider>,
      ),
    ).toThrow(/PermissionContext/)
  })
})

// Regression for the mobile report (PERMW-REQ-1: the four pills stay visible).
// On a phone the one-line pill group was wider than the card, could not shrink
// or wrap, and "Allow" ran off the right edge with no way to reach it. Now the
// bar stacks the pills into a two-row grid when they do not fit on one line.
// jsdom has no layout engine (onLayout never fires), so the width decision is
// pinned on the pure helper and the render on the default one-line row.
describe("ControlsBar — narrow cards stack the pills (PERMW-REQ-1)", () => {
  it("stacks only when the one-line pills are wider than the bar", () => {
    expect(shouldStackPills(300, 440)).toBe(true)
    expect(shouldStackPills(600, 440)).toBe(false)
    expect(shouldStackPills(440, 440)).toBe(false)
  })

  it("keeps the one-line row until both widths are measured", () => {
    expect(shouldStackPills(null, 440)).toBe(false)
    expect(shouldStackPills(300, null)).toBe(false)
    // Not laid out yet: the bar measures 0 and its padding takes it below zero.
    expect(shouldStackPills(-8, 0)).toBe(false)
  })

  it("renders the four pills on one row before any layout pass", () => {
    const callbacks = {
      onGrant: vi.fn(),
      onGrantAlways: vi.fn(),
      onDeny: vi.fn(),
      onDenyAlways: vi.fn(),
    }
    render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <PermissionContext.Provider value={callbacks}>
          <ControlsBar permissionRequestId="pr_1" appId="app_1" toolName="files-read" />
        </PermissionContext.Provider>
      </TamaguiProvider>,
    )
    // One-line order; the stacked grid would lead with Deny | Allow instead.
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      i18n.t("mca.permission.denyAlways"),
      i18n.t("mca.permission.deny"),
      i18n.t("mca.permission.allowAlways"),
      i18n.t("mca.permission.allow"),
    ])
  })
})
