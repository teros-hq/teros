import { act, render } from "@testing-library/react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, o?: { defaultValue?: string }) => o?.defaultValue ?? key,
    }),
  }
})

import { WindowContent } from "../components/workspace/WindowContent"
import { currentWindowViewer } from "../hooks/useWindowViewer"
import { useAuthStore } from "../store/authStore"
import { DEFAULT_EDITION } from "../config/edition"
import { useTilingStore } from "../store/tilingStore"
import { registerAllWindowTypes } from "../windows"
import { CLOUD_WINDOW_TYPES } from "../cloud/WindowExtras"
import { buildWindowTypes } from "./uiSync/reportBuilder"
import { canSeeWindow, type WindowTypeDefinition, windowRegistry } from "./windowRegistry"

registerAllWindowTypes()

const CLOUD_ONLY = [
  "monitoring",
  "latitude-signals",
  "teros-provider",
  ...CLOUD_WINDOW_TYPES,
  "agent-usage",
  "model-health",
  "session-trace",
  "feedback-admin",
  "agent-cores",
  "feature-flags",
]
const BOTH = ["mcas", "users"]

const PROBE = "__edition_probe__"
const probe: WindowTypeDefinition = {
  type: PROBE,
  audience: "admin",
  edition: "cloud",
  displayName: PROBE,
  icon: (() => null) as unknown as WindowTypeDefinition["icon"],
  color: "#000000",
  getTitle: () => PROBE,
  defaultSize: { width: 100, height: 100 },
  component: (() => (
    <div data-testid="probe-content" />
  )) as unknown as WindowTypeDefinition["component"],
  serialize: (props) => props,
  deserialize: (data) => data,
}
windowRegistry.register(probe)

function signIn(edition?: "cloud" | "self-hosted") {
  useAuthStore.setState({
    user: { userId: "u1", email: "a@example.com", role: "admin", ...(edition ? { edition } : {}) },
  } as any)
}

beforeEach(() => {
  windowRegistry.setViewer(currentWindowViewer)
  useTilingStore.getState().resetState()
})

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
})

describe("window edition declaration", () => {
  it("every cloud-only admin window declares edition cloud; the both-edition ones declare none", () => {
    for (const type of CLOUD_ONLY) expect(windowRegistry.get(type)?.edition).toBe("cloud")
    for (const type of BOTH) expect(windowRegistry.get(type)?.edition).toBeUndefined()
  })

  it("a cloud-only window is not openable by a self-hosted admin, and is by a cloud admin", () => {
    for (const type of CLOUD_ONLY) {
      const def = windowRegistry.get(type)!
      expect(canSeeWindow(def, { role: "admin", edition: "self-hosted" })).toBe(false)
      expect(canSeeWindow(def, { role: "admin", edition: "cloud" })).toBe(true)
    }
    for (const type of BOTH) {
      expect(
        canSeeWindow(windowRegistry.get(type)!, { role: "admin", edition: "self-hosted" }),
      ).toBe(true)
    }
  })

  it("openWindow refuses a cloud-only window on self-hosted and opens it on cloud", () => {
    signIn("self-hosted")
    for (const type of CLOUD_ONLY) expect(useTilingStore.getState().openWindow(type, {})).toBeNull()
    expect(useTilingStore.getState().openWindow("users", {})).not.toBeNull()
    signIn("cloud")
    expect(useTilingStore.getState().openWindow("monitoring", {})).not.toBeNull()
  })

  it("replaceWindow will not turn a window into a cloud-only one on self-hosted", () => {
    signIn("self-hosted")
    const id = useTilingStore.getState().openWindow("users", {}) as string
    useTilingStore.getState().replaceWindow(id, "monitoring", {})
    expect(useTilingStore.getState().windows[id].type).toBe("users")
  })

  it("the window catalog sent to the agent leaves cloud-only types out on self-hosted", () => {
    signIn("self-hosted")
    const selfHosted = buildWindowTypes().map((w) => w.type)
    for (const type of CLOUD_ONLY) expect(selfHosted).not.toContain(type)
    expect(selfHosted).toContain("users")
    signIn("cloud")
    expect(buildWindowTypes().map((w) => w.type)).toEqual(expect.arrayContaining(CLOUD_ONLY))
  })

  it.runIf(DEFAULT_EDITION === "cloud")("on the cloud an admin whose edition has not arrived yet sees the cloud admin windows from the first render, as on dev", () => {
    signIn(undefined)
    expect(currentWindowViewer().edition).toBe("cloud")
    expect(windowRegistry.canOpen(windowRegistry.get("monitoring")!)).toBe(true)
    expect(useTilingStore.getState().openWindow("monitoring", {})).not.toBeNull()
  })

  it("a restored cloud-only window closes quietly on self-hosted", () => {
    signIn("cloud")
    const id = useTilingStore.getState().openWindow(PROBE, {}) as string
    expect(id).toBeTruthy()
    signIn("self-hosted")
    const view = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <WindowContent window={{ id, type: PROBE, props: {} }} />
      </TamaguiProvider>,
    )
    expect(view.queryByTestId("probe-content")).toBeNull()
    expect(useTilingStore.getState().windows[id]).toBeUndefined()
  })

  it("while the edition is unknown a cloud-only window follows the default edition, as the rest of the app, and stays open", () => {
    signIn("cloud")
    const id = useTilingStore.getState().openWindow(PROBE, {}) as string
    signIn(undefined)
    const view = render(
      <TamaguiProvider config={config} defaultTheme="dark">
        <WindowContent window={{ id, type: PROBE, props: {} }} />
      </TamaguiProvider>,
    )
    if (DEFAULT_EDITION === "cloud") expect(view.getByTestId("probe-content")).toBeTruthy()
    else expect(view.queryByTestId("probe-content")).toBeNull()
    expect(useTilingStore.getState().windows[id]).toBeDefined()
    act(() => signIn("cloud"))
    expect(view.getByTestId("probe-content")).toBeTruthy()
    expect(useTilingStore.getState().windows[id]).toBeDefined()
  })
})
