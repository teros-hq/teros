/** NavbarShell renders the navbar with children and opens About Teros (LGL-REQ-4). */
import { act, fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("./Navbar", () => ({
  Navbar: ({ children, onAbout }: any) => (
    <div data-testid="navbar">
      {children}
      <button type="button" data-testid="navbar-about" onClick={onAbout} />
    </div>
  ),
}))
vi.mock("../legal/AboutTerosDialog", () => ({
  AboutTerosDialog: ({ open }: { open: boolean }) => (open ? <span data-testid="about-teros" /> : null),
}))

import { NavbarShell } from "./NavbarShell"

describe("NavbarShell", () => {
  it("renders the navbar with children", () => {
    render(<NavbarShell>child</NavbarShell>)
    expect(screen.getByTestId("navbar").textContent).toBe("child")
  })
  it("[LGL-AC-3] the navbar's About Teros entry opens the dialog", async () => {
    render(<NavbarShell>child</NavbarShell>)
    expect(screen.queryByTestId("about-teros")).toBeNull()
    await act(async () => {
      fireEvent.click(screen.getByTestId("navbar-about"))
    })
    expect(screen.getByTestId("about-teros")).toBeTruthy()
  })
})
