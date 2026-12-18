/**
 * The switch in the person's menu and Home of Focus mode, over the real stores.
 * The WS client and the realtime sources are doubles.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../tamagui.config"

const h = vi.hoisted(() => ({
  toast: vi.fn(),
  save: vi.fn(),
  create: vi.fn(),
  recording: { value: false },
  recent: { value: [] as any[] },
  waiting: { value: [] as any[] },
  opened: [] as [string, any][],
}))

vi.mock("react-i18next", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock("../Toast", () => ({ useToast: () => ({ error: h.toast }) }))
vi.mock("../../services/terosClientSingleton", () => ({
  getTerosClient: () => ({
    on: vi.fn(),
    off: vi.fn(),
    isConnected: () => false,
    profile: { updateProfile: h.save },
    channel: { createWithMessage: h.create },
  }),
}))
const refresh = async () => {}
vi.mock("../../hooks/navbar/useRecentConversations", () => ({
  useRecentConversations: () => ({
    recentConversations: h.recent.value,
    refreshConversations: refresh,
    handleConversationChange: () => {},
  }),
}))
vi.mock("../waiting/useWaiting", () => ({ useWaiting: () => ({ rows: h.waiting.value }) }))
const voiceNote = { blob: new Blob(["x"], { type: "audio/webm" }), duration: 3, url: "blob:x" }
const file = { fileId: "f1", url: "/f1", originalName: "ventas.pdf", mimeType: "application/pdf", size: 10 }
// The composer is the chat's own; here it only hands over what it would send.
vi.mock("../InputComposer", async () => {
  const React = await import("react")
  return {
    InputComposer: ({ onSend }: any) => {
      const [text, setText] = React.useState("")
      const send = (...a: any[]) => onSend(...a).then((r: any) => r.success && setText(""))
      return (
        <>
          <textarea data-testid="composer" value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" data-testid="send" onClick={() => send(text)} />
          <button type="button" data-testid="send-audio" onClick={() => send("", voiceNote)} />
          <button type="button" data-testid="send-file" onClick={() => send("Resúmelo", undefined, [file])} />
        </>
      )
    },
  }
})
vi.mock("../../windows/TodoWindow/data/useTodoApp", () => ({ useTodoApp: () => ({ status: "notInstalled" }) }))
vi.mock("../../store/recordingSessionStore", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  hasActiveRecording: () => h.recording.value,
}))

import { useAuthStore } from "../../store/authStore"
import { useNavbarStore } from "../../store/navbarStore"
import { useTilingStore } from "../../store/tilingStore"
import { useUnsavedWork } from "../../store/unsavedWork"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { UserMenu } from "../navbar/UserMenu"
import { FocusHome } from "./FocusHome"
import { useInterfaceMode } from "./useInterfaceMode"

const ui = (node: ReactNode) =>
  render(
    <TamaguiProvider config={config} defaultTheme="light">
      {node}
    </TamaguiProvider>,
  )
const mode = () => useAuthStore.getState().user?.interfaceMode
const ws = (workspaceId: string) => ({ workspaceId, name: workspaceId, role: "owner" }) as any

beforeEach(() => {
  h.toast.mockReset()
  h.save.mockReset().mockResolvedValue({})
  h.create.mockReset().mockResolvedValue({ channelId: "ch_new" })
  h.recording.value = false
  h.recent.value = []
  h.waiting.value = []
  h.opened.length = 0
  useUnsavedWork.setState({ windows: {} })
  useAuthStore.setState({ user: { userId: "u1", name: "Ana Ruiz", interfaceMode: "focus" } as any })
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as any)
  useNavbarStore.setState({
    isLoaded: true,
    workspaces: [ws("ws_1")],
    agents: [
      { agentId: "a_ws", name: "Marius", workspaceId: "ws_1" },
      { agentId: "a_main", name: "Alice Vega" },
    ] as any,
  })
  useTilingStore.setState({
    openWindow: ((type: string, props: any) => {
      h.opened.push([type, props])
      return "w"
    }) as any,
  })
})

/** The person's menu as the Navbar mounts it. */
function Menu() {
  const setMode = useInterfaceMode()
  const now = useAuthStore((st) => st.user?.interfaceMode)
  return <UserMenu bottom={0} isAdmin={false} onClose={() => {}} onOpen={() => {}} mode={now} onMode={(next) => void setMode(next)} />
}

describe("the switch in the person's menu", () => {
  const press = () => fireEvent.click(screen.getByTestId("user-menu-mode"))

  it("[FOCUS-AC-7] offers the other mode and saves it, both ways", async () => {
    ui(<Menu />)
    expect(screen.getByTestId("user-menu-mode").textContent).toBe("focus.mode.advanced")
    press()
    await waitFor(() => expect(h.save).toHaveBeenLastCalledWith({ interfaceMode: "advanced" }))
    expect(screen.getByTestId("user-menu-mode").textContent).toBe("focus.mode.focus")
    press()
    await waitFor(() => expect(h.save).toHaveBeenLastCalledWith({ interfaceMode: "focus" }))
    expect(mode()).toBe("focus")
  })

  it("[FOCUS-AC-7] a failed save puts the previous mode back and says so", async () => {
    h.save.mockRejectedValue(new Error("offline"))
    ui(<Menu />)
    press()
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith("focus.mode.saveFailed"))
    expect(mode()).toBe("focus")
  })

  it("[FOCUS-AC-7] a recording or unsaved changes stop it", () => {
    ui(<Menu />)
    h.recording.value = true
    press()
    expect(h.toast).toHaveBeenLastCalledWith("focus.mode.recording")
    h.recording.value = false
    useTilingStore.setState({ windows: { w1: { id: "w1", desktopIndex: 0, containerId: "c" } } as any })
    useUnsavedWork.setState({ windows: { w1: true } })
    press()
    expect(h.toast).toHaveBeenLastCalledWith("focus.mode.unsaved")
    expect(h.save).not.toHaveBeenCalled()
    expect(mode()).toBe("focus")
  })
})

describe("Home", () => {
  const ask = (text: string) => {
    fireEvent.change(screen.getByTestId("composer"), { target: { value: text } })
    fireEvent.click(screen.getByTestId("send"))
  }

  it("[FOCUS-AC-9] asks the main agent and opens the conversation", async () => {
    ui(<FocusHome />)
    ask("Prepara la newsletter")
    await waitFor(() => expect(h.opened).toHaveLength(1))
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "a_main",
        content: { type: "text", text: "Prepara la newsletter" },
        workspaceId: "ws_1",
      }),
    )
    expect(h.opened[0]).toEqual(["chat", { workspaceId: "ws_1", channelId: "ch_new", agentId: "a_main", agentName: "Alice Vega" }])
  })

  it("[FOCUS-AC-9] a voice note and a file start the conversation too", async () => {
    ui(<FocusHome />)
    fireEvent.click(screen.getByTestId("send-audio"))
    await waitFor(() => expect(h.opened).toHaveLength(1))
    expect(h.create.mock.calls[0][0].content).toMatchObject({ type: "voice", mimeType: "audio/webm", duration: 3 })
    fireEvent.click(screen.getByTestId("send-file"))
    await waitFor(() => expect(h.opened).toHaveLength(2))
    expect(h.create.mock.calls[1][0].content).toMatchObject({ type: "file", filename: "ventas.pdf" })
  })

  it("[FOCUS-AC-8] what waits for the person is there and opens in its window; nothing waits, no block", () => {
    const { unmount } = ui(<FocusHome />)
    expect(screen.queryByText("waiting.title")).toBeNull()
    unmount()
    h.waiting.value = [{ kind: "review", id: "review:1", workspaceId: "ws_1", agent: { name: "Alice Vega" }, since: 0, stopped: false, title: "Newsletter" }]
    ui(<FocusHome />)
    fireEvent.click(screen.getByText("Newsletter"))
    expect(h.opened).toEqual([["waiting", expect.objectContaining({ workspaceId: "ws_1", pick: expect.objectContaining({ id: "review:1" }) })]])
  })

  it("[FOCUS-AC-9] keeps the text when it fails", async () => {
    h.create.mockRejectedValue(new Error("offline"))
    ui(<FocusHome />)
    ask("Prepara la newsletter")
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith("focus.sendFailed"))
    expect((screen.getByTestId("composer") as HTMLTextAreaElement).value).toBe("Prepara la newsletter")
    expect(h.opened).toEqual([])
  })

  it("[FOCUS-AC-9] only an account without conversations sees the examples, and one of them is a request", async () => {
    h.recent.value = [{ channelId: "ch_1", title: "Newsletter" }]
    const { unmount } = ui(<FocusHome />)
    await act(async () => {})
    expect(screen.queryByTestId("focus-example-plan")).toBeNull()
    unmount()
    h.recent.value = []
    ui(<FocusHome />)
    fireEvent.click(await screen.findByTestId("focus-example-plan"))
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1))
  })
})
