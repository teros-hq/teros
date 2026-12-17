import type { AppRequestCard as Request } from "@teros/shared"
import { act, fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"

const h = vi.hoisted(() => {
  const listeners = new Map<string, Set<(e: unknown) => void>>()
  const state = {
    request: null as unknown,
    composer: null as null | { onSend: (...a: unknown[]) => Promise<{ success: boolean }> },
  }
  const answer = async () => ({ request: state.request })
  const api = {
    get: vi.fn(answer),
    press: vi.fn(answer),
    refuse: vi.fn(answer),
    say: vi.fn(answer),
  }
  const client = {
    appRequest: api,
    app: { configureCredentials: vi.fn(async () => ({})) },
    openAuthWindow: vi.fn(),
    connectAppOAuth: vi.fn(async () => ({ success: true })),
    on: (name: string, fn: (e: unknown) => void) => {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(fn))
    },
    off: (name: string, fn: (e: unknown) => void) => listeners.get(name)?.delete(fn),
  }
  const emit = (name: string, e: unknown) => {
    for (const fn of listeners.get(name) ?? []) fn(e)
  }
  return { state, api, client, emit }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../../store/tilingStore", () => ({
  useTilingStore: Object.assign(() => undefined, { getState: () => ({ openWindow: vi.fn() }) }),
}))
vi.mock("../InputComposer", () => ({
  InputComposer: (props: NonNullable<typeof h.state.composer>) => {
    h.state.composer = props
    return <div data-testid="composer" />
  },
}))

vi.mock("../mca", () => ({
  McaRegistry: { getToolCallRendererByMcpId: () => () => null },
  DefaultToolCallRenderer: () => null,
}))

import { AppRequestCard } from "./AppRequestCard"
import { ToolCallBlock } from "../chat/bubbles/ToolCallBlock"
import { askedApp } from "./askedApp"

const agent = (name: string, role: string) => ({
  agentId: name.toLowerCase(),
  name,
  role,
  avatarUrl: null,
})
const IRIS = {
  agent: agent("Iris Vidal", "customers"),
  reason: "To write to the customers every week.",
  origin: { kind: "task" as const, nodeId: "node_1" },
}
const MAYA = {
  agent: agent("Maya Chen", "sales"),
  reason: "To write to three sellers.",
  origin: { kind: "task" as const, nodeId: "node_2" },
}
function request(extra: Partial<Request> = {}): Request {
  return {
    requestId: "req_1",
    workspaceId: "ws_1",
    workspaceName: "Owning",
    app: { mcaId: "mca.google.gmail", name: "Gmail" },
    status: "open",
    step: { kind: "install", connects: true, inWindow: true },
    asked: { step: "install", connects: true },
    halfDone: false,
    sharesAccount: false,
    askers: [IRIS, MAYA],
    mine: true,
    canAnswer: true,
    said: null,
    createdAt: 1,
    resolvedAt: null,
    ...extra,
  }
}
const connect = (extra: Partial<Request> = {}) =>
  request({
    step: { kind: "connect", appId: "app_1", keys: null, via: "Google" },
    asked: { step: "connect", connects: true },
    halfDone: true,
    ...extra,
  })
const KEY = { name: "APIKEY", label: "API Key", hint: null, required: true }

async function show(r: Request, onEnd = vi.fn()) {
  h.state.request = r
  const view = renderWithTamagui(
    <AppRequestCard workspaceId="ws_1" requestId="req_1" place="window" onEnd={onEnd} />,
  )
  await waitFor(() => view.getByTestId("request-card"))
  const text = () => view.container.textContent ?? ""
  const press = (id: string) => act(async () => void fireEvent.click(view.getByTestId(id)))
  const change = (next: Request, asked: string[] = []) => {
    h.state.request = next
    return act(async () =>
      h.emit("app-request.changed", { workspaceId: "ws_1", requestId: next.requestId, asked }),
    )
  }
  return { ...view, text, press, change, onEnd }
}

beforeEach(async () => {
  vi.clearAllMocks()
  await i18n.changeLanguage("en-US")
  h.client.openAuthWindow.mockReturnValue({ close: vi.fn() })
  h.client.connectAppOAuth.mockResolvedValue({ success: true })
})

describe("the card", () => {
  it("[PREQ-AC-6] company and who asks, question, reasons and buttons, in that order", async () => {
    const { text } = await show(request())
    const parts = [
      "Owning",
      "Iris and Maya",
      "Shall we connect Gmail for Iris and Maya?",
      "To write to the customers every week.",
      "To write to three sellers.",
      "Install and connect",
      "Not now",
      "Something else",
    ]
    const at = parts.map((p) => text().indexOf(p))
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(at).not.toContain(-1)
  })

  it("[PREQ-AC-6] answered in another place, it is answered here", async () => {
    const { text, change, queryByTestId, onEnd } = await show(request())
    await change(request({ status: "done", step: null, canAnswer: false }))
    expect(text()).toContain("Iris and Maya can use Gmail")
    expect(queryByTestId("request-go")).toBeNull()
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ denied: false }))
  })

  it("[PREQ-AC-6] follows its request when it passes to another person", async () => {
    const { text, change } = await show(request())
    await change(request({ requestId: "req_2", mine: false, canAnswer: false }), ["req_1"])
    expect(text()).toContain("Waiting for whoever can answer it.")
  })

  it("[PREQ-AC-2] each state has its button", async () => {
    const button = async (r: Request) => {
      const view = await show(r)
      const label = view.getByTestId("request-go").textContent
      view.unmount()
      return label
    }
    expect(
      await button(request({ step: { kind: "install", connects: false, inWindow: false } })),
    ).toBe("Install")
    expect(await button(connect({ halfDone: false }))).toBe("Connect")
    const accounts = [{ appId: "app_1", name: "Gmail" }]
    expect(await button(request({ step: { kind: "access", accounts } }))).toBe("Give access")
  })
})

describe("doing it", () => {
  it("[PREQ-AC-7] one press installs it and goes on to sign in, in a window opened on the press", async () => {
    const opened = { close: vi.fn() }
    h.client.openAuthWindow.mockReturnValue(opened)
    const { press, change, text } = await show(request())
    h.state.request = connect()
    let finish = (_: { success: boolean }) => {}
    h.client.connectAppOAuth.mockReturnValue(new Promise((r) => (finish = r)))
    await press("request-go")
    expect(h.client.openAuthWindow).toHaveBeenCalledBefore(h.api.press)
    expect(h.client.connectAppOAuth).toHaveBeenCalledWith("app_1", undefined, opened)
    expect(text()).toContain("Finish in the Google window that has just opened.")
    await act(async () => finish({ success: true }))
    // Not done until the server says so (PREQ-REQ-9).
    expect(text()).toContain("Connecting Gmail…")
    expect(text()).not.toContain("can use Gmail")
    await change(request({ status: "done", step: null, canAnswer: false }))
    expect(text()).toContain("Iris and Maya can use Gmail")
  })

  it("[PREQ-AC-7] the key goes to the app and the card forgets it", async () => {
    const step = { kind: "connect" as const, appId: "app_1", keys: [KEY], via: null }
    const { press, getByTestId, text, container } = await show(
      request({ step: { kind: "install", connects: true, inWindow: false } }),
    )
    h.state.request = connect({ step })
    await press("request-go")
    expect(h.client.openAuthWindow).not.toHaveBeenCalled()
    const field = getByTestId("request-key-APIKEY") as HTMLInputElement
    expect(field.type).toBe("password")
    fireEvent.change(field, { target: { value: " sk_1 " } })
    await press("request-connect")
    expect(h.client.app.configureCredentials).toHaveBeenCalledWith("app_1", { APIKEY: "sk_1" })
    expect(text()).toContain("Connecting Gmail…")
    expect(container.innerHTML).not.toContain("sk_1")
  })

  it("[PREQ-AC-7] with two accounts it asks which", async () => {
    const accounts = [
      { appId: "app_1", name: "Gmail" },
      { appId: "app_2", name: "Gmail sales" },
    ]
    const { press } = await show(request({ step: { kind: "access", accounts } }))
    await press("request-go")
    expect(h.api.press).not.toHaveBeenCalled()
    await press("request-account-app_2")
    await press("request-go")
    expect(h.api.press).toHaveBeenCalledWith({ workspaceId: "ws_1", requestId: "req_1" }, "app_2")
  })

  it("[PREQ-AC-7] says before pressing that the workspace will use that account", async () => {
    const { text } = await show(request({ sharesAccount: true }))
    expect(text()).toContain("Everyone in Owning will use it with the account you connect.")
  })

  it("[PREQ-AC-8] closing the sign-in leaves it open, saying what is missing", async () => {
    h.client.connectAppOAuth.mockRejectedValue(new Error("closed"))
    const { press, text, getByTestId } = await show(request())
    h.state.request = connect()
    await press("request-go")
    expect(text()).toContain("Gmail is installed, but you still have to sign in.")
    expect(getByTestId("request-go").textContent).toBe("Connect")
  })

  it("[PREQ-AC-8] if it cannot be installed, it says why and can be tried again", async () => {
    const opened = { close: vi.fn() }
    h.client.openAuthWindow.mockReturnValue(opened)
    h.api.press.mockRejectedValueOnce(
      Object.assign(new Error("Only one per workspace"), { code: "INSTALL_FAILED" }),
    )
    const { press, text, getByTestId } = await show(request())
    await press("request-go")
    expect(text()).toContain("Gmail could not be installed: Only one per workspace")
    expect(opened.close).toHaveBeenCalled()
    expect(getByTestId("request-go")).toBeTruthy()
  })
})

describe("answering otherwise", () => {
  it("[PREQ-AC-9] not now", async () => {
    const { press, text } = await show(request({ askers: [IRIS] }))
    h.state.request = request({ askers: [IRIS], status: "refused", step: null, canAnswer: false })
    await press("request-not-now")
    expect(h.api.refuse).toHaveBeenCalled()
    expect(text()).toContain("Iris will not use Gmail")
  })

  it("[PREQ-AC-9] with words", async () => {
    const { press, text } = await show(request())
    await press("request-something-else")
    h.state.request = request({ status: "said", said: "Only Maya", step: null, canAnswer: false })
    await act(async () => void (await h.state.composer?.onSend("Only Maya")))
    expect(h.api.say).toHaveBeenCalledWith(expect.anything(), { text: "Only Maya", files: [] })
    expect(text()).toContain("Only Maya")
    expect(text()).toContain("Iris and Maya have your answer")
  })
})

it("[PREQ-AC-10] the card is drawn for both tools that ask, and only when they made a request", () => {
  const output = JSON.stringify({ status: "requested", workspaceId: "ws_1", requestId: "req_1" })
  const ref = { workspaceId: "ws_1", requestId: "req_1" }
  expect(askedApp({ mcaId: "mca.teros.requests", toolName: "requests_request-app", output })).toEqual(ref)
  expect(askedApp({ mcaId: "mca.teros.core", toolName: "teros-core_show-app-auth", output })).toEqual(ref)
  expect(askedApp({ mcaId: "mca.other", toolName: "requests_request-app", output })).toBeNull()
  const usable = JSON.stringify({ status: "usable" })
  expect(
    askedApp({ mcaId: "mca.teros.requests", toolName: "requests_request-app", output: usable }),
  ).toBeNull()
})

it("[PREQ-AC-6] the call of an agent is drawn as its card in the conversation", async () => {
  h.state.request = request()
  const view = renderWithTamagui(
    <ToolCallBlock
      tool={{
        toolCallId: "tc_1",
        toolName: "requests_request-app",
        mcaId: "mca.teros.requests",
        status: "completed",
        input: { app: "Gmail", reason: "To write to customers." },
        output: JSON.stringify({ workspaceId: "ws_1", requestId: "req_1" }, null, 2),
      }}
    />,
  )
  await waitFor(() => view.getByTestId("request-card"))
  expect(view.getByTestId("request-go")).toBeTruthy()
})
