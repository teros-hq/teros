/**
 * The navbar_v2 switch follows the flags once they load, whatever started the
 * session. On a fresh browser the session starts on the sign-in screen (form
 * or dev auto-login); the flags used to be loaded only on the restored-session
 * path, so NavbarShell stayed on navbar v1 until a reload.
 *
 * Renders the real NavbarShell over the real flags store and hook; only the
 * two navbars and the transport are stand-ins.
 */
import { act, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../components/Navbar", () => ({ Navbar: () => <div data-testid="old" /> }))
vi.mock("../components/navbarV2/NavbarV2", () => ({ NavbarV2: () => <div data-testid="v2" /> }))

import { NavbarShell } from "../components/navbarV2/NavbarShell"
import { useFeatureFlagsStore } from "../store/featureFlagsStore"
import { renderWithTamagui } from "../test/renderWithTamagui"
import { subscribeFeatureFlags } from "./featureFlagsSync"

/** A transport stand-in: listeners by event, `emit` delivers a frame. */
function fakeClient(flags: Record<string, unknown>) {
  const handlers = new Map<string, Set<(data: any) => void>>()
  return {
    on: (event: string, h: (data: any) => void) => {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event)!.add(h)
    },
    off: (event: string, h: (data: any) => void) => handlers.get(event)?.delete(h),
    emit: (event: string, data?: unknown) => handlers.get(event)?.forEach((h) => h(data)),
    featureFlags: { getAll: vi.fn(async () => ({ flags: flags as Record<string, any> })) },
  }
}

const NAVBAR_V2_ON = { navbar_v2: { value: true, source: "user_override", type: "boolean" } }

describe("feature flags sync → navbar_v2 switch", () => {
  beforeEach(() => useFeatureFlagsStore.getState().resetSession())
  afterEach(() => useFeatureFlagsStore.getState().resetSession())

  it("a session started on the sign-in screen loads the flags and the shell switches to navbar v2 without a reload", async () => {
    const client = fakeClient(NAVBAR_V2_ON)
    const unsubscribe = subscribeFeatureFlags(client)
    renderWithTamagui(<NavbarShell />)
    // Before any session the flag is at its default: navbar v1.
    expect(screen.getByTestId("old")).toBeTruthy()

    // The sign-in (dev auto-login here) ends in the transport's auth_success.
    await act(async () => {
      client.emit("authenticated", { userId: "user_dev" })
    })

    expect(client.featureFlags.getAll).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId("v2")).toBeTruthy()
    expect(screen.queryByTestId("old")).toBeNull()
    unsubscribe()
  })

  it("a featureFlags.changed push switches the mounted shell back, and unsubscribing stops both", async () => {
    const client = fakeClient(NAVBAR_V2_ON)
    const unsubscribe = subscribeFeatureFlags(client)
    renderWithTamagui(<NavbarShell />)
    await act(async () => {
      client.emit("authenticated")
    })
    expect(screen.getByTestId("v2")).toBeTruthy()

    act(() => client.emit("featureFlags.changed", { changes: [{ flagKey: "navbar_v2", value: false, source: "user_override" }] }))
    expect(screen.getByTestId("old")).toBeTruthy()

    unsubscribe()
    await act(async () => {
      client.emit("authenticated")
    })
    expect(client.featureFlags.getAll).toHaveBeenCalledTimes(1)
  })
})
