/**
 * RISO — a message that throws while rendering is replaced alone.
 */
import { act, render, screen } from "@testing-library/react"
import type { ReactElement } from "react"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../tamagui.config"
import i18n from "../i18n"
import { reportError } from "../lib/observability"
import { type Message, useChatStore } from "../store/chatStore"
import { MessageItem } from "./MessageItem"

const tr = (key: string) => i18n.t(key) as string

vi.mock("../lib/observability", () => ({ reportError: vi.fn() }))
vi.mock("../hooks/useFeatureFlag", () => ({ useFeatureFlag: () => false }))
vi.mock("expo-router", () => ({ useRouter: () => ({}), router: {} }))
vi.mock("./voice/OverheardRow", () => ({ OverheardRow: () => null }))
vi.mock("./chat/bubbles", () => ({
  THREAD_MAX_WIDTH: 760,
  threadPadH: () => 16,
  useChatPane: () => ({ compact: false }),
}))
// The real store pulls the whole client; the row only selects from it.
vi.mock("../store/chatStore", async () => {
  const { create } = await vi.importActual<typeof import("zustand")>("zustand")
  return { useChatStore: create(() => ({ messages: {}, channels: {} })) }
})

const SECRET_TEXT = "message-secret-51bd"

vi.mock("./MessageBubble", async () => {
  const { Text } = await vi.importActual<typeof import("react-native")>("react-native")
  return {
    MessageBubble: ({ message }: { message: Message }) => {
      const text = message.content.type === "text" ? message.content.text : ""
      if (text.includes("message-secret-51bd")) throw new Error("bubble boom")
      return <Text>{text}</Text>
    },
  }
})

function message(id: string, text: string): Message {
  return {
    id,
    channelId: "ch_1",
    sender: "agent",
    timestamp: new Date("2026-11-26T10:00:00Z"),
    content: { type: "text", text },
  } as Message
}

function ui(children: ReactElement) {
  return (
    <TamaguiProvider config={config} defaultTheme="dark">
      {children}
    </TamaguiProvider>
  )
}

describe("RISO — messages are isolated", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, "error").mockImplementation(() => {})
    useChatStore.setState({
      channels: {},
      messages: {
        m1: message("m1", "before"),
        m2: message("m2", `${SECRET_TEXT} breaks its bubble`),
        m3: message("m3", "after"),
      },
    } as never)
  })

  it("[RISO-AC-5] a message whose bubble throws is replaced by the one-line notice; the messages around it stay", () => {
    render(
      ui(
        <>
          <MessageItem messageId="m1" nextMessageId="m2" />
          <MessageItem messageId="m2" previousMessageId="m1" nextMessageId="m3" />
          <MessageItem messageId="m3" previousMessageId="m2" />
        </>,
      ),
    )
    expect(screen.getByText("before")).toBeTruthy()
    expect(screen.getByText("after")).toBeTruthy()
    expect(screen.getAllByText(tr("errors.messageNotDisplayed"))).toHaveLength(1)
  })

  it("[RISO-AC-9] the report of a failed message carries no text of the message", () => {
    render(ui(<MessageItem messageId="m2" />))
    expect(reportError).toHaveBeenCalledTimes(1)
    const [error, report] = vi.mocked(reportError).mock.calls[0]
    const context = report?.extra
    expect((error as Error).message).toBe("bubble boom")
    expect(context).toMatchObject({ boundary: "message" })
    expect(context).not.toHaveProperty("mcaId")
    expect(JSON.stringify(context)).not.toContain(SECRET_TEXT)
  })

  it("[RISO-AC-6] a failed message is rendered again when its content changes", () => {
    render(ui(<MessageItem messageId="m2" />))
    expect(screen.getByText(tr("errors.messageNotDisplayed"))).toBeTruthy()
    act(() => {
      useChatStore.setState((state) => ({
        messages: { ...state.messages, m2: message("m2", "fixed") },
      }))
    })
    expect(screen.getByText("fixed")).toBeTruthy()
    expect(screen.queryByText(tr("errors.messageNotDisplayed"))).toBeNull()
  })
})
