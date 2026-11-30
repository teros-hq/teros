import { render, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEmailSignUpAvailable } from "./useSignUpStatus"

function Probe() {
  return <span data-testid="email">{String(useEmailSignUpAvailable())}</span>
}

const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ emailCode: false }), { status: 200 }))

beforeEach(() => {
  fetchSpy.mockClear()
  vi.stubGlobal("fetch", fetchSpy)
  window.localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (window as any).__TEROS_CONFIG__
})

describe("email sign-up availability per edition", () => {
  it("on the cloud the sign-up and forgot-password pages ask the backend nothing, as on dev", async () => {
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "http://backend.test", wsUrl: "", edition: "cloud" }
    const view = render(<Probe />)
    await new Promise((r) => setTimeout(r, 20))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(view.getByTestId("email").textContent).toBe("true")
  })

  it("on self-hosted the page asks the backend whether email codes can be sent", async () => {
    ;(window as any).__TEROS_CONFIG__ = { backendUrl: "http://backend.test", wsUrl: "", edition: "self-hosted" }
    const view = render(<Probe />)
    await waitFor(() => expect(view.getByTestId("email").textContent).toBe("false"))
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toBe("http://backend.test/api/sign-up-status")
  })
})
