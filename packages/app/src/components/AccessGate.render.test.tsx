import "../i18n"
import { cleanup, fireEvent, screen } from "@testing-library/react"
import { Linking } from "react-native"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SALES_MEETING_URL, salesMeetingUrl } from "../lib/salesMeeting"
import { useAuthStore } from "../store/authStore"
import { renderWithTamagui } from "../test/renderWithTamagui"
import { AccessGate } from "./AccessGate"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function waitingUser(edition: "self-hosted" | "cloud") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", accessGranted: false, edition },
    isHydrated: true,
    isAuthenticated: true,
  } as any)
}

describe("AccessGate on a self-hosted install", () => {
  it("tells a person without access that the admin of this Teros grants it", () => {
    waitingUser("self-hosted")
    const { container, getByText } = renderWithTamagui(
      <AccessGate client={null}>
        <div>app</div>
      </AccessGate>,
    )
    expect(getByText("Your account is waiting for access")).toBeTruthy()
    expect(getByText("An admin grants your access from Users")).toBeTruthy()
    expect(container.textContent).not.toMatch(/private beta|waitlist|founder|lista de espera/i)
  })

  it("[UM-AC-8] offers no Talk to sales action", () => {
    waitingUser("self-hosted")
    const { container } = renderWithTamagui(
      <AccessGate client={null}>
        <div>app</div>
      </AccessGate>,
    )
    expect(screen.queryByTestId("access-gate-talk-to-sales")).toBeNull()
    expect(container.textContent).not.toMatch(/talk to sales/i)
  })

  it("lets a person with access straight through", () => {
    useAuthStore.setState({ user: { userId: "u1", email: "a@example.com", accessGranted: true }, isHydrated: true } as any)
    const { getByText } = renderWithTamagui(
      <AccessGate client={null}>
        <div>app</div>
      </AccessGate>,
    )
    expect(getByText("app")).toBeTruthy()
  })
})

describe("[UM-AC-8] Waitlist Contact Sales CTA on the cloud edition (verifies UM-REQ-11)", () => {
  function renderCloud() {
    useAuthStore.setState({
      user: { userId: "u1", email: "lead@example.com", accessGranted: false, edition: "cloud" },
      isHydrated: true,
      isAuthenticated: true,
    } as any)
    return renderWithTamagui(
      <AccessGate client={null}>
        <div>app</div>
      </AccessGate>,
    )
  }

  it("[UM-AC-8] a waitlisted user gets the Talk to sales action next to Sign out", () => {
    renderCloud()
    expect(screen.getByTestId("access-gate-talk-to-sales")).toBeTruthy()
    expect(screen.getByText("Talk to sales")).toBeTruthy()
    expect(screen.getByText("Sign out")).toBeTruthy()
  })

  it("[UM-AC-8] pressing Talk to sales opens the sales meeting calendar", () => {
    const open = vi.spyOn(Linking, "openURL").mockResolvedValue(true)
    renderCloud()
    fireEvent.click(screen.getByTestId("access-gate-talk-to-sales"))
    expect(open).toHaveBeenCalledWith(`${SALES_MEETING_URL}?email=lead%40example.com`)
  })

  it("[UM-AC-8] the calendar link is prefilled with the lead's email and name", () => {
    expect(salesMeetingUrl({ email: " ana@acme.io ", name: "Ana María López" })).toBe(
      `${SALES_MEETING_URL}?email=ana%40acme.io&firstName=Ana&lastName=Mar%C3%ADa+L%C3%B3pez`,
    )
    expect(salesMeetingUrl({})).toBe(SALES_MEETING_URL)
  })

  it("[UM-AC-8] a user with access granted never sees the action", () => {
    useAuthStore.setState({
      user: { userId: "u2", email: "member@teros.ai", accessGranted: true, edition: "cloud" },
      isHydrated: true,
    } as any)
    renderWithTamagui(
      <AccessGate client={null}>
        <div>app</div>
      </AccessGate>,
    )
    expect(screen.queryByTestId("access-gate-talk-to-sales")).toBeNull()
    expect(screen.getByText("app")).toBeTruthy()
  })
})
