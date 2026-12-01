/** navbar_v2 flag switch: off → current Navbar, on → NavbarV2. Both open About Teros (LGL-REQ-4). */
import { act, fireEvent, render, screen } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const flag = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock("../../hooks/useFeatureFlag", () => ({ useFeatureFlag: () => flag.value }))
vi.mock("../Navbar", () => ({
  Navbar: ({ children, onAbout }: any) => (
    <div data-testid="old">
      {children}
      <button type="button" data-testid="old-about" onClick={onAbout} />
    </div>
  ),
}))
vi.mock("./NavbarV2", () => ({
  NavbarV2: ({ children, onAbout }: any) => (
    <div data-testid="v2">
      {children}
      <button type="button" data-testid="v2-about" onClick={onAbout} />
    </div>
  ),
}))
vi.mock("../legal/AboutTerosDialog", () => ({
  AboutTerosDialog: ({ open }: { open: boolean }) => (open ? <span data-testid="about-teros" /> : null),
}))

import { NavbarShell } from "./NavbarShell"

describe("NavbarShell", () => {
  beforeEach(() => {
    flag.value = false
  })
  it("flag off (default) renders the current Navbar with children", () => {
    render(<NavbarShell>child</NavbarShell>)
    expect(screen.getByTestId("old").textContent).toBe("child")
    expect(screen.queryByTestId("v2")).toBeNull()
  })
  it("flag on renders NavbarV2 with children", () => {
    flag.value = true
    render(<NavbarShell>child</NavbarShell>)
    expect(screen.getByTestId("v2").textContent).toBe("child")
    expect(screen.queryByTestId("old")).toBeNull()
  })
  for (const on of [false, true]) {
    it(`[LGL-AC-3] flag ${on ? "on" : "off"}: the navbar's About Teros entry opens the dialog`, async () => {
      flag.value = on
      render(<NavbarShell>child</NavbarShell>)
      expect(screen.queryByTestId("about-teros")).toBeNull()
      await act(async () => {
        fireEvent.click(screen.getByTestId(on ? "v2-about" : "old-about"))
      })
      expect(screen.getByTestId("about-teros")).toBeTruthy()
    })
  }
})
