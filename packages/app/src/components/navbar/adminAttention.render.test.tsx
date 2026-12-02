import { renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({ setup: { status: () => new Promise(() => {}) } }),
}))

import i18n from "../../i18n"
import { currentWindowViewer } from "../../hooks/useWindowViewer"
import { windowRegistry } from "../../services/windowRegistry"
import { useAuthStore } from "../../store/authStore"
import { pendingSetupCount, useSetupStore } from "../../store/setupStore"
import { registerAllWindowTypes } from "../../windows"
import { useAdminAttention } from "./adminAttention"

registerAllWindowTypes()
windowRegistry.setViewer(currentWindowViewer)

const feature = (id: string, state: string) => ({ id, kind: "feature", title: id, level: "recommended", who: "operator", state, source: "none" })
const app = (id: string, state: string, members?: string[]) => ({ id, kind: "app", title: id, level: "optional", who: "operator", state, source: "none", ...(members ? { members } : {}) })

const STATUS = {
  edition: "self-hosted",
  isAdmin: true,
  summary: { ready: 0, total: 0, pendingRecommended: 3 },
  capabilities: {},
  requirements: [
    feature("model.default", "missing"),
    feature("model.background", "missing"),
    feature("memory", "missing"),
    feature("voice.notes", "missing"),
    feature("apps.runtime", "broken"),
    feature("email", "missing"),
    app("oauth.google", "missing", ["mca.google.docs", "mca.google.drive"]),
    app("app.mca.twilio", "ready"),
  ],
} as any

afterEach(() => {
  useAuthStore.setState({ user: null } as any)
  useSetupStore.setState({ status: null, capabilities: null, loading: false } as any)
})

describe("navbar v2 avatar count", () => {
  it("Setup's number is the sum of the summary counters: essentials + recommended + teamwork", () => {
    expect(pendingSetupCount(STATUS)).toBe(4)
    expect(pendingSetupCount({ ...STATUS, isAdmin: false })).toBe(0)
  })

  it("shows Setup's number and says what it is; Agent Apps stays a dot inside the menu", async () => {
    await i18n.changeLanguage("en-US")
    useAuthStore.setState({ user: { userId: "u1", role: "admin", edition: "self-hosted" } } as any)
    useSetupStore.setState({ status: STATUS } as any)
    const { result } = renderHook(() => useAdminAttention(true))
    expect(result.current.count).toBe(4)
    expect(result.current.label).toBe("4 things need your attention in this menu. Setup: 4 things need action.")
  })

  it("is hidden when nothing is pending and for a member", () => {
    useAuthStore.setState({ user: { userId: "u1", role: "admin", edition: "self-hosted" } } as any)
    useSetupStore.setState({
      status: { ...STATUS, requirements: STATUS.requirements.map((r: any) => ({ ...r, state: "ready" })) },
    } as any)
    expect(renderHook(() => useAdminAttention(true)).result.current).toEqual({ count: 0, label: null })
    useSetupStore.setState({ status: STATUS } as any)
    expect(renderHook(() => useAdminAttention(false)).result.current).toEqual({ count: 0, label: null })
  })
})
