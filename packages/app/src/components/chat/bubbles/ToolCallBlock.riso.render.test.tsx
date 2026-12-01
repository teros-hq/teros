/**
 * RISO — a tool card that throws while rendering is replaced alone.
 *
 * The registry is stubbed so each test decides which renderer a tool gets; the
 * default card is the real one, because the replacement must offer its real
 * permission decisions (RISO-REQ-3).
 */
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { ReactElement } from "react"
import { Text } from "react-native"
import { TamaguiProvider } from "tamagui"
import { beforeEach, describe, expect, it, vi } from "vitest"
import config from "../../../../tamagui.config"
import i18n from "../../../i18n"
import { reportError } from "../../../lib/observability"
import { PermissionContext, type PermissionContextValue } from "../../mca/types"
import { ToolCallBlock } from "./ToolCallBlock"
import type { ToolCall } from "./types"

const tr = (key: string, opts?: Record<string, unknown>) => i18n.t(key, opts) as string

vi.mock("../../../lib/observability", () => ({ reportError: vi.fn() }))

const useToolDetails = vi.hoisted(() => vi.fn())
vi.mock("../../../hooks/mca/useToolDetails", () => ({
  useToolDetails: (...args: unknown[]) => useToolDetails(...args),
  toolDetailsCache: { reset: () => {} },
}))

const h = vi.hoisted(() => ({
  /** mcaId → renderer; anything else gets `Healthy`. */
  renderers: new Map<string, (props: Record<string, unknown>) => ReactElement | null>(),
  /** When true the default card throws too. */
  defaultThrows: { value: false },
}))

vi.mock("../../mca", async () => {
  const actual = await vi.importActual<typeof import("../../mca/DefaultToolCallRenderer")>(
    "../../mca/DefaultToolCallRenderer",
  )
  const RealDefault = actual.DefaultToolCallRenderer
  const { Text: RNText } = await vi.importActual<typeof import("react-native")>("react-native")
  const Healthy = (props: Record<string, unknown>) => (
    <RNText>{`healthy ${String(props.toolCallId)}`}</RNText>
  )
  return {
    McaRegistry: {
      getToolCallRendererByMcpId: (mcaId?: string) => h.renderers.get(mcaId ?? "") ?? Healthy,
    },
    DefaultToolCallRenderer: (props: Record<string, unknown>) => {
      if (h.defaultThrows.value) throw new Error("default boom")
      return <RealDefault {...(props as any)} />
    },
  }
})

const SECRET_INPUT = "input-secret-7f3a"
const SECRET_OUTPUT = "output-secret-9c1e"

function tool(over: Partial<ToolCall>): ToolCall {
  return {
    toolCallId: "tc_1",
    toolName: "send-email",
    mcaId: "mca.healthy",
    appId: "app_1",
    input: { to: SECRET_INPUT },
    status: "completed",
    output: SECRET_OUTPUT,
    ...over,
  } as ToolCall
}

const callbacks: PermissionContextValue = {
  onGrant: vi.fn(),
  onGrantAlways: vi.fn(),
  onDeny: vi.fn(),
  onDenyAlways: vi.fn(),
}

function ui(children: ReactElement) {
  return (
    <TamaguiProvider config={config} defaultTheme="dark">
      <PermissionContext.Provider value={callbacks}>{children}</PermissionContext.Provider>
    </TamaguiProvider>
  )
}

const Boom = () => {
  throw new Error("renderer boom")
}

describe("RISO — tool cards are isolated", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.renderers.clear()
    h.defaultThrows.value = false
    useToolDetails.mockReturnValue({ details: {}, loading: false, failed: false })
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  it("[RISO-AC-1] a card that throws leaves the other cards and the rest of the conversation on screen", () => {
    h.renderers.set("mca.broken", Boom)
    render(
      ui(
        <>
          <Text>a message</Text>
          <ToolCallBlock tool={tool({ toolCallId: "tc_a" })} />
          <ToolCallBlock tool={tool({ toolCallId: "tc_b", mcaId: "mca.broken" })} />
          <ToolCallBlock tool={tool({ toolCallId: "tc_c" })} />
          <Text>the composer</Text>
        </>,
      ),
    )
    expect(screen.getByText("healthy tc_a")).toBeTruthy()
    expect(screen.getByText("healthy tc_c")).toBeTruthy()
    expect(screen.getByText("a message")).toBeTruthy()
    expect(screen.getByText("the composer")).toBeTruthy()
    expect(screen.queryByText(tr("errors.windowContentLoadFailed"))).toBeNull()
  })

  it("[RISO-AC-2] the failed card shows the default card with the call's data and the line about the app's own view", () => {
    h.renderers.set("mca.broken", Boom)
    const { container } = render(ui(<ToolCallBlock tool={tool({ mcaId: "mca.broken" })} />))
    expect(screen.getByText(tr("errors.toolViewFailed"))).toBeTruthy()
    // The default card is there: it is what draws the humanized tool name.
    expect(container.textContent).toMatch(/send.?email/i)
    expect(screen.queryByText(tr("errors.toolNotDisplayed", { tool: "send-email" }))).toBeNull()
  })

  it("[RISO-AC-3] a call waiting for permission whose card throws can be allowed and denied from its replacement", async () => {
    h.renderers.set("mca.broken", Boom)
    const user = userEvent.setup()
    render(
      ui(
        <ToolCallBlock
          tool={tool({
            mcaId: "mca.broken",
            status: "pending_permission",
            permissionRequestId: "perm_1",
            output: undefined,
          })}
        />,
      ),
    )
    await user.click(screen.getByLabelText(tr("mca.permission.allow")))
    expect(callbacks.onGrant).toHaveBeenCalledWith("perm_1")
    await user.click(screen.getByLabelText(tr("mca.permission.deny")))
    expect(callbacks.onDeny).toHaveBeenCalledWith("perm_1")
  })

  it("[RISO-AC-4] when the default card throws too, the card is one line with the tool name and the rest stays", () => {
    h.renderers.set("mca.broken", Boom)
    h.defaultThrows.value = true
    render(
      ui(
        <>
          <ToolCallBlock tool={tool({ toolCallId: "tc_a" })} />
          <ToolCallBlock tool={tool({ toolCallId: "tc_b", mcaId: "mca.broken" })} />
        </>,
      ),
    )
    expect(screen.getByText(tr("errors.toolNotDisplayed", { tool: "send-email" }))).toBeTruthy()
    expect(screen.getByText("healthy tc_a")).toBeTruthy()
    expect(screen.queryByText(tr("errors.toolViewFailed"))).toBeNull()
  })

  it("[RISO-AC-6] a card that failed while running renders with its own renderer once the call completes", () => {
    h.renderers.set("mca.flaky", (props) => {
      if (props.status === "running") throw new Error("partial data")
      return <Text>own view</Text>
    })
    const running = tool({ mcaId: "mca.flaky", status: "running", output: undefined })
    const { rerender } = render(ui(<ToolCallBlock tool={running} />))
    expect(screen.getByText(tr("errors.toolViewFailed"))).toBeTruthy()

    rerender(
      ui(<ToolCallBlock tool={{ ...running, status: "completed", output: "ok" } as ToolCall} />),
    )
    expect(screen.getByText("own view")).toBeTruthy()
    expect(screen.queryByText(tr("errors.toolViewFailed"))).toBeNull()
  })

  it("[RISO-AC-7] a failed card re-rendered with unchanged data is not tried again and is reported once", () => {
    const attempts = { n: 0 }
    h.renderers.set("mca.broken", () => {
      attempts.n += 1
      throw new Error("renderer boom")
    })
    const t = tool({ mcaId: "mca.broken" })
    const { rerender } = render(ui(<ToolCallBlock tool={t} />))
    const afterFirst = attempts.n
    const reportsAfterFirst = vi
      .mocked(reportError)
      .mock.calls.filter(([, ctx]) => ctx?.extra?.boundary === "tool-card").length
    expect(reportsAfterFirst).toBe(1)

    rerender(ui(<ToolCallBlock tool={{ ...t }} />))
    rerender(ui(<ToolCallBlock tool={{ ...t }} />))
    expect(attempts.n).toBe(afterFirst)
    expect(
      vi.mocked(reportError).mock.calls.filter(([, ctx]) => ctx?.extra?.boundary === "tool-card"),
    ).toHaveLength(1)
  })

  it("[RISO-AC-8] the report carries the boundary kind, the app, the tool and the component stack, and none of the input or output", () => {
    h.renderers.set("mca.broken", Boom)
    render(ui(<ToolCallBlock tool={tool({ mcaId: "mca.broken" })} />))
    expect(reportError).toHaveBeenCalledTimes(1)
    const [error, report] = vi.mocked(reportError).mock.calls[0]
    const context = report?.extra
    expect((error as Error).message).toBe("renderer boom")
    expect(context).toMatchObject({
      boundary: "tool-card",
      mcaId: "mca.broken",
      toolName: "send-email",
    })
    expect(typeof context?.componentStack).toBe("string")
    expect((context?.componentStack as string).length).toBeGreaterThan(0)
    const sent = JSON.stringify(context)
    expect(sent).not.toContain(SECRET_INPUT)
    expect(sent).not.toContain(SECRET_OUTPUT)
  })

  it("[RISO-AC-10] a healthy card has the same host elements with and without the boundary", () => {
    const withBoundary = render(ui(<ToolCallBlock tool={tool({ toolCallId: "tc_same" })} />))
    const bare = render(ui(<Text>healthy tc_same</Text>))
    expect(withBoundary.container.innerHTML).toBe(bare.container.innerHTML)
    expect(reportError).not.toHaveBeenCalled()
  })
})
