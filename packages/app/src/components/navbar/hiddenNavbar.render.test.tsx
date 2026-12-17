/**
 * NAV-REQ-26..29 — a button on the first line of the screen shows and hides the
 * navbar and dragging its edge changes its width; hidden, it peeks from the
 * screen's left edge and says when something waits.
 */
import { act, fireEvent, render, screen } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

vi.mock("react-i18next", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock("expo-router", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock("expo-linear-gradient", () => ({ LinearGradient: () => null }))
vi.mock("../voice/VoicePresenceBlock", () => ({ VoicePresenceBlock: () => null }))
vi.mock("../DesktopIndicator", () => ({ DesktopIndicator: () => null }))
vi.mock("../NewConversationModal", () => ({ NewConversationModal: () => null }))
vi.mock("../workspace/FrameMelt", () => ({ FrameMelt: () => null }))
vi.mock("../Toast", () => ({ useToast: () => ({}) }))
const pending = { count: 0 }
vi.mock("../waiting/WaitingEntry", async () => {
  const { useEffect } = await import("react")
  return {
    WaitingCount: () => null,
    WaitingEntry: ({ onCount }: { onCount?: (n: number) => void }) => {
      useEffect(() => onCount?.(pending.count), [onCount])
      return null
    },
  }
})
vi.mock("../../services/terosClientSingleton", () => {
  const anything: any = new Proxy(() => anything, {
    get: (_t, prop) => (prop === "isConnected" ? () => false : prop === "then" ? undefined : anything),
    apply: () => Promise.resolve({}),
  })
  return { getTerosClient: () => anything }
})
vi.mock("../../hooks/navbar/useNavbarRealtimeSync", () => ({ useNavbarRealtimeSync: () => {} }))

import { useNavbarStore } from "../../store/navbarStore"
import { useUiPreferencesStore } from "../../store/uiPreferencesStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { Navbar } from "./Navbar"
import { isNavbarShortcut, PEEK_CLOSE_MS, PEEK_OPEN_MS } from "./navbarVisibility"
import { usePinsStore } from "./pinsStore"

const wrapper = ({ children }: { children: ReactNode }) => (
  <TamaguiProvider config={config} defaultTheme="dark">
    {children}
  </TamaguiProvider>
)
const show = () =>
  render(
    <Navbar userName="Pablo" userRole="owner">
      <div data-testid="content" />
    </Navbar>,
    { wrapper },
  )

beforeEach(() => {
  Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1200 })
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 800 })
  window.dispatchEvent(new Event("resize"))
  localStorage.clear()
  pending.count = 0
  useWorkspaceStore.setState({ activeWorkspaceId: "ws" } as any)
  useNavbarStore.setState({
    isLoaded: true,
    isExpanded: true,
    isHidden: false,
    workspaces: [{ workspaceId: "ws", name: "Private", role: "owner", volumeId: "v", type: "private" }],
    agents: [],
  } as any)
  usePinsStore.setState({ byWorkspace: { ws: [] }, loading: {} } as any)
  useUiPreferencesStore.setState({ theme: "dark" } as any)
})
afterEach(() => {
  vi.useRealTimers()
})

/** The button the person sees: a hidden navbar keeps its own, off screen. */
const toggle = () => {
  const navbar = screen.getByTestId("navbar")
  return screen.getAllByTestId("navbar-toggle").find((b) => visible() || !navbar.contains(b)) as HTMLElement
}
const visible = () => getComputedStyle(screen.getByTestId("navbar")).visibility !== "hidden"

describe("the navbar's button", () => {
  it("[NAV-AC-23] is the last of the brand's row when wide and in the corner when hidden", () => {
    show()
    const brand = screen.getByLabelText("nav.home").parentElement as HTMLElement
    expect(brand.lastElementChild?.contains(toggle())).toBe(true)
    fireEvent.click(toggle())
    expect(visible()).toBe(false)
    expect(toggle()).toBeTruthy()
  })

  it("[NAV-AC-24] hides the navbar and brings it back at the width it had", () => {
    useNavbarStore.setState({ isExpanded: false })
    show()
    fireEvent.keyDown(document.body, { code: "KeyB", ctrlKey: true })
    expect(useNavbarStore.getState()).toMatchObject({ isHidden: true, isExpanded: false })
    fireEvent.click(toggle())
    expect(visible()).toBe(true)
    expect(screen.getByTestId("navbar-rail")).toBeTruthy()
  })

  it("[NAV-AC-24] the choice survives a reload", async () => {
    useNavbarStore.getState().setHidden(true)
    await act(async () => {})
    useNavbarStore.setState({ isHidden: false })
    await useNavbarStore.getState().loadExpandedState()
    expect(useNavbarStore.getState().isHidden).toBe(true)
  })

  it("[NAV-AC-27] marks that something waits only while the navbar is hidden", () => {
    pending.count = 2
    show()
    expect(screen.queryByTestId("navbar-toggle-waiting")).toBeNull()
    fireEvent.click(screen.getByTestId("navbar-toggle"))
    expect(screen.getByTestId("navbar-toggle-waiting")).toBeTruthy()
  })
})

describe("the shortcut", () => {
  const key = { code: "KeyB", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
  it("[NAV-AC-25] is ⌘B on a Mac and Ctrl+B elsewhere", () => {
    expect(isNavbarShortcut({ ...key, metaKey: true }, true)).toBe(true)
    expect(isNavbarShortcut({ ...key, ctrlKey: true }, true)).toBe(false)
    expect(isNavbarShortcut({ ...key, ctrlKey: true }, false)).toBe(true)
    expect(isNavbarShortcut({ ...key, metaKey: true, shiftKey: true }, true)).toBe(false)
    expect(isNavbarShortcut(key, true)).toBe(false)
  })

  it("[NAV-AC-25] toggles the navbar, also from a text input that keeps its keys", () => {
    show()
    fireEvent.keyDown(document.body, { code: "KeyB", ctrlKey: true })
    expect(useNavbarStore.getState().isHidden).toBe(true)
    const input = screen.getByTestId("content")
    input.addEventListener("keydown", (e) => e.stopPropagation())
    fireEvent.keyDown(input, { code: "KeyB", ctrlKey: true })
    expect(useNavbarStore.getState().isHidden).toBe(false)
  })
})

describe("the edge", () => {
  const pointer = (type: string, node: EventTarget, clientX: number) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 })
    Object.assign(e, { pointerId: 1, pointerType: "mouse" })
    act(() => void node.dispatchEvent(e))
  }
  const state = () => {
    const { isHidden, isExpanded } = useNavbarStore.getState()
    return isHidden ? "hidden" : isExpanded ? "wide" : "rail"
  }

  it("[NAV-AC-29] dragging it left makes the navbar a rail and then hides it; dragging back brings it", () => {
    vi.useFakeTimers()
    show()
    const handle = screen.getByTestId("navbar-edge").firstElementChild as HTMLElement
    pointer("pointerdown", handle, 272)
    pointer("pointermove", document, 260)
    expect(state()).toBe("wide")
    pointer("pointermove", document, 120)
    expect(state()).toBe("rail")
    pointer("pointermove", document, 8)
    expect(state()).toBe("hidden")
    // Gone at once: only the peek slides.
    expect(getComputedStyle(screen.getByTestId("navbar")).transition).toBe("none")
    pointer("pointermove", document, 90)
    expect(state()).toBe("rail")
    pointer("pointermove", document, 250)
    expect(state()).toBe("wide")
    pointer("pointermove", document, 4)
    pointer("pointerup", document, 4)
    expect(state()).toBe("hidden")
    // It comes back as it was before the drag, not as the rail it went through.
    expect(useNavbarStore.getState().isExpanded).toBe(true)

    // Let go on the edge: no peek until the pointer has been elsewhere.
    const edge = screen.getByTestId("navbar-edge")
    fireEvent.mouseEnter(edge)
    act(() => void vi.advanceTimersByTime(1000))
    expect(visible()).toBe(false)
    fireEvent.mouseLeave(edge)
    fireEvent.mouseMove(document.body, { clientX: 300 })
    fireEvent.mouseEnter(edge)
    act(() => void vi.advanceTimersByTime(PEEK_OPEN_MS))
    expect(visible()).toBe(true)
  })

  it("[NAV-AC-23] the rail's first control makes it wide, also from a peek", () => {
    useNavbarStore.setState({ isExpanded: false })
    show()
    const widen = screen.getByTestId("navbar-widen")
    expect(screen.getByTestId("navbar-rail").firstElementChild).toBe(widen)
    fireEvent.click(widen)
    expect(state()).toBe("wide")

    act(() => useNavbarStore.setState({ isExpanded: false, isHidden: true }))
    fireEvent.click(screen.getByTestId("navbar-widen"))
    expect(state()).toBe("wide")
  })
})

describe("the peek", () => {
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

  it("[NAV-AC-26] resting on the screen's edge shows the hidden navbar and leaving it hides it again", () => {
    vi.useFakeTimers()
    useNavbarStore.setState({ isHidden: true })
    show()
    const edge = screen.getByTestId("navbar-edge")
    fireEvent.mouseEnter(edge)
    wait(PEEK_OPEN_MS - 20)
    expect(visible()).toBe(false)
    wait(20)
    expect(visible()).toBe(true)
    expect(useNavbarStore.getState().isHidden).toBe(true)

    fireEvent.mouseMove(document.body, { clientX: 200 })
    wait(1000)
    expect(visible()).toBe(true)
    fireEvent.mouseMove(document.body, { clientX: 700 })
    wait(PEEK_CLOSE_MS)
    expect(visible()).toBe(false)
    expect(getComputedStyle(screen.getByTestId("navbar")).transition).toContain("transform")
  })

  it("[NAV-AC-26] crossing the edge does not open it, and an open menu keeps it", () => {
    vi.useFakeTimers()
    useNavbarStore.setState({ isHidden: true })
    show()
    const edge = screen.getByTestId("navbar-edge")
    fireEvent.mouseEnter(edge)
    wait(40)
    fireEvent.mouseLeave(edge)
    wait(1000)
    expect(visible()).toBe(false)

    fireEvent.mouseEnter(edge)
    wait(PEEK_OPEN_MS)
    fireEvent.click(screen.getByTestId("navbar-workspace"))
    fireEvent.mouseMove(document.body, { clientX: 700 })
    wait(1000)
    expect(visible()).toBe(true)
  })

  it("[NAV-AC-28] a tab dragged to the screen's edge brings the navbar, and dragging it away takes it back", () => {
    useNavbarStore.setState({ isHidden: true })
    show()
    const over = (clientX: number) => {
      const e = new Event("dragover", { bubbles: true, cancelable: true })
      Object.assign(e, { clientX, clientY: 5, dataTransfer: { types: ["text/plain"] } })
      const node = screen.getByTestId("navbar")
      node.getBoundingClientRect = () => ({ left: -312, right: -40, top: 0, bottom: 800 }) as DOMRect
      act(() => void document.body.dispatchEvent(e))
    }
    over(400)
    expect(visible()).toBe(false)
    over(10)
    expect(visible()).toBe(true)
    over(200)
    expect(visible()).toBe(true)
    over(600)
    expect(visible()).toBe(false)
  })
})
