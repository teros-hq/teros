import type { DecisionTopic, WaitingItem } from "@teros/shared"
import { act, fireEvent, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import i18n from "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"

const h = vi.hoisted(() => {
  const listeners = new Map<string, Set<(e: unknown) => void>>()
  const state = {
    items: [] as unknown[],
    counts: {} as Record<string, number>,
    topics: [] as unknown[],
    decided: [] as any[],
    nodes: {} as Record<string, unknown>,
    composer: null as null | {
      onSend: (...a: unknown[]) => Promise<{ success: boolean }>
      placeholder: string
    },
    openWindow: vi.fn(),
  }
  const client = {
    waiting: {
      list: vi.fn(async () => ({ items: state.items })),
      counts: vi.fn(async () => ({ counts: state.counts })),
    },
    decision: {
      topics: vi.fn(async () => ({ topics: state.topics })),
      setDecider: vi.fn(async () => ({})),
      list: vi.fn(async (q: { topic?: string; text?: string }) => ({
        decisions: state.decided.filter(
          (d) =>
            (!q.topic || d.topic?.topicId === q.topic) && (!q.text || d.question.includes(q.text)),
        ),
      })),
    },
    app: { subscribeTodo: async () => ({}), updateToolPermission: vi.fn(async () => ({})) },
    channel: {
      subscribe: vi.fn(async () => ({})),
      transcribeAudio: vi.fn(async () => ({ text: "Take the third one out" })),
    },
    respondToToolPermission: vi.fn(),
    on: (name: string, fn: (e: unknown) => void) => {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(fn))
    },
    off: (name: string, fn: (e: unknown) => void) => listeners.get(name)?.delete(fn),
  }
  const emit = (name: string) => {
    for (const fn of listeners.get(name) ?? []) fn({})
  }
  return { state, client, emit, mutate: vi.fn(async () => ({})) }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../../store/tilingStore", () => ({
  useTilingStore: Object.assign(() => undefined, {
    getState: () => ({ windows: {}, activeDesktopIndex: 0, openWindow: h.state.openWindow }),
  }),
}))
vi.mock("../../components/needsYou/useTerminalNeeds", () => ({ useTerminalNeeds: () => [] }))
vi.mock("../../components/needsYou/TerminalNeedRow", () => ({ TerminalNeedRow: () => null }))
vi.mock("../../components/decisions/LazyDecisionCard", () => ({
  LazyDecisionCard: ({ decisionId }: { decisionId: string }) => (
    <div data-testid="decision">{decisionId}</div>
  ),
}))
vi.mock("expo-router", () => ({ useRouter: () => ({}) }))
// The registry's fallback renderer: the tool's own card without the catalogue.
vi.mock("../../components/mca", async () => {
  const { DefaultToolCallRenderer } = await import("../../components/mca/DefaultToolCallRenderer")
  return { McaRegistry: { getToolCallRendererByMcpId: () => DefaultToolCallRenderer } }
})
vi.mock("../../hooks/mca/useToolDetails", () => ({
  useToolDetails: () => ({ details: {}, loading: false, failed: false }),
}))
vi.mock("../../hooks/chat/useChatInput", () => ({
  audioToBase64: async () => ({ base64Data: "QQ==", mimeType: "audio/webm" }),
}))
vi.mock("../../components/InputComposer", () => ({
  InputComposer: (props: NonNullable<typeof h.state.composer>) => {
    h.state.composer = props
    return <div data-testid="composer">{props.placeholder}</div>
  },
}))
vi.mock("../TodoWindow/data/useTodoApp", () => ({ useTodoApp: () => ({ appId: "app_tasks" }) }))
vi.mock("../TodoWindow/data/todoStore", () => ({
  mutate: h.mutate,
  watchNode: () => () => {},
  useAppSlice: (_: string, pick: (s: unknown) => unknown) =>
    pick({ details: h.state.nodes, detailStatus: {} }),
}))
vi.mock("../TodoWindow/data/usePeople", () => ({
  usePeople: () => ({
    me: "u1",
    people: [
      { kind: "user", id: "u1", name: "Ana" },
      { kind: "agent", id: "a1", name: "Bruno Vidal" },
    ],
  }),
}))

import { useWaitingCounts } from "../../components/waiting/useWaiting"
import { WaitingEntry } from "../../components/waiting/WaitingEntry"
import { useNavbarStore } from "../../store/navbarStore"
import { useWorkspaceStore } from "../../store/workspaceStore"
import { migrateLegacyWindow } from "../TodoWindow/scope/legacyWindows"
import { useChatStore } from "../../store/chatStore"
import { WaitingWindowContent } from "./WaitingWindowContent"

const bruno = { agentId: "a1", name: "Bruno Vidal", role: "product", avatarUrl: null }
const sara = { agentId: "a2", name: "Sara Prat", role: "brand", avatarUrl: null }
const base = { workspaceId: "ws_1", stopped: false }
const decision: WaitingItem = {
  ...base,
  kind: "decision",
  id: "dec_1",
  decisionId: "dec_1",
  agent: bruno,
  since: 1,
  stopped: true,
  title: "Spend 40 a month?",
}
const question: WaitingItem = {
  ...base,
  kind: "question",
  id: "n_q",
  nodeId: "n_q",
  agent: bruno,
  since: 2,
  stopped: true,
  title: "Which client?",
  task: "Prepare the invoice",
  returnsTo: "review",
}
const review: WaitingItem = {
  ...base,
  kind: "review",
  id: "n_r",
  nodeId: "n_r",
  agent: sara,
  since: 3,
  title: "The texts of the prices page",
}
const task: WaitingItem = {
  ...base,
  kind: "task",
  id: "n_t",
  nodeId: "n_t",
  agent: bruno,
  since: 4,
  title: "Call the accountant",
  plannedFor: null,
}
const permission: WaitingItem = {
  ...base,
  kind: "permission",
  id: "msg_1",
  messageId: "msg_1",
  channelId: "ch_1",
  requestId: "pr_1",
  agent: bruno,
  since: 1,
  stopped: true,
  title: "files-read",
  tool: {
    toolCallId: "tc_1",
    toolName: "files-read",
    appId: "app_1",
    input: {},
    irreversible: false,
  },
}
const gmail: WaitingItem = {
  ...base,
  kind: "app",
  id: "req_1",
  requestId: "req_1",
  mcaId: "mca.google.gmail",
  agent: bruno,
  agents: [bruno, sara],
  since: 1,
  stopped: true,
  title: "Gmail",
  step: "install",
  connects: true,
}
const node = (nodeId: string, extra = {}) => ({
  nodeId,
  description: "",
  instructions: "",
  input: null,
  output: { format: "markdown", markdown: "Three plans" },
  allowedTransitions: ["done"],
  ...extra,
})

const role = (r: "admin" | "write") =>
  useNavbarStore.setState({
    workspaces: [{ workspaceId: "ws_1", name: "Noting", role: r, volumeId: "v" }],
  })

/** The window measures itself: the test DOM has no size, so the screen's is used. */
const screenWidth = (px: number) => {
  Object.defineProperty(window, "innerWidth", { value: px, configurable: true })
  Object.defineProperty(document.documentElement, "clientWidth", { value: px, configurable: true })
  fireEvent(window, new Event("resize"))
}

async function draw(items: WaitingItem[]) {
  h.state.items = items
  const r = renderWithTamagui(<WaitingWindowContent windowId="w" workspaceId="ws_1" />)
  await waitFor(() =>
    expect(r.queryByTestId("waiting-list") ?? r.queryByTestId("waiting-alone")).toBeTruthy(),
  )
  return r
}
/** The server stops giving the items that were answered. */
const answeredOnServer = async (...ids: string[]) => {
  h.state.items = (h.state.items as WaitingItem[]).filter((i) => !ids.includes(i.id))
  await act(async () => h.emit("todo_node_changed"))
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(h.state, {
    composer: null,
    counts: {},
    topics: [],
    decided: [],
    nodes: { n_r: node("n_r"), n_t: node("n_t") },
  })
  useWorkspaceStore.setState({ activeWorkspaceId: "ws_1" } as never)
  role("admin")
  screenWidth(1200)
})

describe("Pending", () => {
  it("[WAIT-AC-3] it opens on the first item with its card, and each row says what it is", async () => {
    const r = await draw([decision, review])
    await waitFor(() => expect(r.getByTestId("decision").textContent).toBe("dec_1"))
    const row = within(r.getByTestId("waiting-row-dec_1"))
    expect(row.getByText("Spend 40 a month?")).toBeTruthy()
    expect(row.getByText(/^Decision, /)).toBeTruthy()
    expect(row.getByText("Bruno cannot go on")).toBeTruthy()
    expect(within(r.getByTestId("waiting-row-n_r")).queryByText(/cannot go on/)).toBeNull()
  })

  it("[WAIT-AC-3] on a narrow window it is the list, the card over it, and a way back", async () => {
    screenWidth(390)
    const r = await draw([decision, review])
    expect(r.queryByTestId("waiting-detail")).toBeNull()
    fireEvent.click(r.getByTestId("waiting-row-n_r"))
    expect(r.getByTestId("waiting-card")).toBeTruthy()
    expect(r.queryByTestId("waiting-list")).toBeNull()
    fireEvent.click(r.getByTestId("waiting-back"))
    expect(r.getByTestId("waiting-list")).toBeTruthy()
  })

  it("[WAIT-AC-4] choosing an agent leaves only theirs; with one agent there are no chips", async () => {
    const r = await draw([decision, question, review])
    expect(r.getByTestId("waiting-agent-all").textContent).toContain("3")
    expect(r.getByTestId("waiting-agent-a1").textContent).toContain("2")
    fireEvent.click(r.getByTestId("waiting-agent-a2"))
    expect(r.queryByTestId("waiting-row-dec_1")).toBeNull()
    expect(r.getByTestId("waiting-row-n_r")).toBeTruthy()
    r.unmount()
    const one = await draw([decision, question])
    await waitFor(() => expect(one.getByTestId("waiting-row-n_q")).toBeTruthy())
    expect(one.queryByTestId("waiting-agent-all")).toBeNull()
  })

  it("[PREQ-AC-10] the app two agents need is under both and counts once", async () => {
    const r = await draw([gmail, review])
    const row = within(r.getByTestId("waiting-row-req_1"))
    expect(row.getByText("Shall we connect Gmail for Bruno and Sara?")).toBeTruthy()
    expect(row.getByText(/^App, /)).toBeTruthy()
    expect(row.getByText("Bruno and Sara cannot go on")).toBeTruthy()
    expect(r.getByTestId("waiting-agent-all").textContent).toContain("2")
    expect(r.getByTestId("waiting-agent-a1").textContent).toContain("1")
    expect(r.getByTestId("waiting-agent-a2").textContent).toContain("2")
    fireEvent.click(r.getByTestId("waiting-agent-a1"))
    expect(r.getByTestId("waiting-row-req_1")).toBeTruthy()
    expect(r.queryByTestId("waiting-row-n_r")).toBeNull()
  })

  it("[WAIT-AC-5] a review is accepted: it stays checked, and the next one is chosen in the list", async () => {
    const r = await draw([review, task])
    expect(r.getByTestId("waiting-delivered").textContent).toContain("Three plans")
    fireEvent.click(r.getByTestId("waiting-accept"))
    await waitFor(() => expect(r.getByTestId("waiting-answered")).toBeTruthy())
    expect(h.mutate).toHaveBeenCalledWith("app_tasks", "set-state", {
      nodeId: "n_r",
      state: "done",
    })
    await answeredOnServer("n_r")
    expect(within(r.getByTestId("waiting-row-n_r")).getByTestId("waiting-check")).toBeTruthy()
    expect(within(r.getByTestId("waiting-detail")).queryByText("Call the accountant")).toBeNull()
    expect(r.queryByText("It's fine")).toBeNull()
    fireEvent.click(r.getByTestId("waiting-row-n_t"))
    expect(r.getByTestId("waiting-finish")).toBeTruthy()
  })

  it("[WAIT-AC-5] what was delivered is seen before it is accepted", async () => {
    h.state.nodes = {}
    const r = await draw([review])
    expect(r.getByTestId("waiting-unseen").textContent).toBe("Loading…")
    fireEvent.click(r.getByTestId("waiting-accept"))
    expect(h.mutate).not.toHaveBeenCalled()
  })

  it("[WAIT-AC-5] a review is sent back with a voice note, in words", async () => {
    const r = await draw([review])
    fireEvent.click(r.getByTestId("waiting-changes"))
    await act(async () => {
      await h.state.composer?.onSend("", { blob: new Blob(), duration: 3 })
    })
    const reply = "Take the third one out"
    expect(h.mutate).toHaveBeenCalledWith("app_tasks", "set-state", {
      nodeId: "n_r",
      state: "working",
      reply,
    })
    expect(r.getByText(reply)).toBeTruthy()
    expect(r.getByText("Sent back. Sara corrects it and gives it to you again.")).toBeTruthy()
  })

  it("[WAIT-AC-5] a question is answered and the task returns to where it was", async () => {
    const r = await draw([question])
    expect(r.getAllByText("Which client?").length).toBe(2)
    await act(async () => {
      await h.state.composer?.onSend("Clinica Sol")
    })
    expect(h.mutate).toHaveBeenCalledWith("app_tasks", "set-state", {
      nodeId: "n_q",
      state: "review",
      reply: "Clinica Sol",
    })
    expect(r.getByText("Answered. Bruno goes on.")).toBeTruthy()
  })

  it("[WAIT-AC-5] a task is finished, or goes back to its agent with what the person says", async () => {
    const r = await draw([task])
    fireEvent.click(r.getByTestId("waiting-else"))
    await act(async () => {
      await h.state.composer?.onSend("You call them")
    })
    expect(h.mutate.mock.calls).toEqual([
      ["app_tasks", "add-log-entry", { nodeId: "n_t", text: "Handed back: You call them" }],
      ["app_tasks", "assign-node", { nodeId: "n_t", assignee: { kind: "agent", id: "a1" } }],
    ])
    expect(r.getByText("Understood. Bruno has the task again.")).toBeTruthy()
    r.unmount()
    const alone = await draw([{ ...task, agent: null }])
    expect(alone.queryByTestId("waiting-else")).toBeNull()
    fireEvent.click(alone.getByTestId("waiting-finish"))
    await waitFor(() => expect(alone.getByTestId("waiting-answered")).toBeTruthy())
  })

  it("[WAIT-AC-5] what could not be saved says so and still waits", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    h.mutate.mockRejectedValueOnce(new Error("no"))
    const r = await draw([review])
    fireEvent.click(r.getByTestId("waiting-accept"))
    await waitFor(() => expect(r.getByRole("alert")).toBeTruthy())
    expect(r.queryByTestId("waiting-check")).toBeNull()
  })

  it("[WAIT-AC-5] answered in another place, it is answered here too", async () => {
    const r = await draw([review, task])
    await answeredOnServer("n_r")
    await waitFor(() => expect(r.getByText("It is no longer waiting.")).toBeTruthy())
  })

  it("[PERMW-AC-1] always allowing asks first, and then keeps the rule", async () => {
    const r = await draw([permission])
    fireEvent.click(r.getByLabelText("Always allow"))
    expect(h.client.respondToToolPermission).not.toHaveBeenCalled()
    const en = i18n.getFixedT("en-US")
    fireEvent.click(await waitFor(() => r.getByLabelText(en("mca.permission.confirm"))))
    await waitFor(() => expect(h.client.respondToToolPermission).toHaveBeenCalledWith("pr_1", true))
    expect(h.client.app.updateToolPermission).toHaveBeenCalledWith("app_1", "files-read", "allow")
    const card = within(r.getByTestId("waiting-answered"))
    expect(card.getByText("Bruno can use “Files Read”")).toBeTruthy()
    expect(card.getByText(/^You allowed it for good/)).toBeTruthy()
    expect(card.queryByText("Always allow")).toBeNull()
    expect(card.queryByRole("button")).toBeNull()
  })

  it("[WAIT-AC-5] [PERMW-AC-1] a permission is answered with its own four buttons, once the conversation is open", async () => {
    const r = await draw([permission])
    expect(h.client.channel.subscribe).toHaveBeenCalledWith("ch_1")
    const names = ["Always deny", "Deny", "Always allow", "Allow"]
    await waitFor(() => names.map((n) => expect(r.getByLabelText(n)).toBeTruthy()))
    fireEvent.click(r.getByLabelText("Allow"))
    expect(h.client.respondToToolPermission).toHaveBeenCalledWith("pr_1", true)
    await waitFor(() => expect(r.getByText("You allowed it this time.")).toBeTruthy())
    // The question is gone from the list too: it says how it ended.
    expect(r.getAllByText("Bruno can use “Files Read”").length).toBe(2)
    expect(r.queryByText(/^Do you let/)).toBeNull()
  })

  it("[WAIT-AC-12] its conversation, loaded from before, does not ask again", async () => {
    useChatStore.getState().upsertToolMessage("msg_1", "ch_1", {
      toolCallId: "tc_1",
      toolName: "files-read",
      status: "pending_permission",
      permissionRequestId: "pr_1",
    })
    const r = await draw([permission])
    fireEvent.click(await waitFor(() => r.getByLabelText("Allow")))
    expect(useChatStore.getState().messages.msg_1.content).toMatchObject({
      status: "running",
      permissionRequestId: undefined,
    })
  })

  it("[WAIT-AC-5] 'More info' brings back what was asked, with what was chosen marked", async () => {
    const r = await draw([
      { ...permission, tool: { ...permission.tool, input: { path: "/a.txt" } } },
      review,
    ])
    fireEvent.click(await waitFor(() => r.getByLabelText("Deny")))
    expect(r.queryByTestId("waiting-context")).toBeNull()
    fireEvent.click(r.getByTestId("waiting-more"))
    const asked = within(r.getByTestId("waiting-context"))
    expect(asked.getByText("Do you let Bruno use “Files Read”?")).toBeTruthy()
    expect(asked.getByText("/a.txt")).toBeTruthy()
    expect(r.getByTestId("waiting-options").textContent).toBe("Always denyDenyAlways allowAllow")
    expect(r.getByTestId("waiting-chosen").textContent).toBe("Deny")
    expect(asked.queryByRole("button", { name: "Allow" })).toBeNull()
    fireEvent.click(r.getByTestId("waiting-more"))
    expect(r.queryByTestId("waiting-context")).toBeNull()

    fireEvent.click(r.getByTestId("waiting-row-n_r"))
    fireEvent.click(r.getByTestId("waiting-accept"))
    fireEvent.click(await waitFor(() => r.getByTestId("waiting-more")))
    expect(r.getByTestId("waiting-delivered").textContent).toContain("Three plans")
    expect(r.getByTestId("waiting-chosen").textContent).toBe("It's fine")
  })

  it("[WAIT-AC-5] a denied permission says so, without a button", async () => {
    const r = await draw([permission])
    fireEvent.click(await waitFor(() => r.getByLabelText("Deny")))
    expect(h.client.respondToToolPermission).toHaveBeenCalledWith("pr_1", false)
    const card = within(r.getByTestId("waiting-answered"))
    expect(card.getByText("Bruno cannot use “Files Read”")).toBeTruthy()
    expect(card.getByText("You denied it this time.")).toBeTruthy()
    expect(card.queryByRole("button")).toBeNull()
  })

  it("with nothing waiting it says so", async () => {
    const r = await draw([])
    expect(r.getByText("Nothing is waiting for you.")).toBeTruthy()
  })
})

const taken = (id: string, extra = {}) => ({
  decisionId: id,
  workspaceId: "ws_1",
  question: `Question ${id}`,
  status: "approved",
  topic: null,
  resolvedAt: 1,
  answer: { decided: `Decided ${id}`, by: { kind: "user", id: "u1", name: "Ana" }, at: 1 },
  ...extra,
})
const money: DecisionTopic = {
  workspaceId: "ws_1",
  topicId: "t_money",
  name: "Money",
  decider: null,
  peopleOnly: true,
}
const brand: DecisionTopic = { ...money, topicId: "t_brand", name: "Brand", peopleOnly: false }

describe("Decided", () => {
  it("[WAIT-AC-6] by topic and by text, with the ones of agents and the replaced ones", async () => {
    h.state.topics = [money, brand]
    h.state.decided = [
      taken("one", {
        topic: { topicId: "t_brand", name: "Brand" },
        answer: { decided: "Tuesdays", by: { kind: "agent", id: "a2", name: "Sara Prat" }, at: 1 },
      }),
      taken("two", { status: "replaced" }),
    ]
    const r = await draw([])
    fireEvent.click(r.getAllByText("Decided")[0])
    await waitFor(() => expect(r.getByTestId("decided-row-one")).toBeTruthy())
    expect(within(r.getByTestId("decided-row-one")).getByText(/^Sara, /)).toBeTruthy()
    expect(within(r.getByTestId("decided-row-two")).getByText(/^No longer valid, /)).toBeTruthy()
    fireEvent.click(r.getByTestId("waiting-topic-t_brand"))
    await waitFor(() => expect(r.queryByTestId("decided-row-two")).toBeNull())
    fireEvent.click(r.getByTestId("waiting-topic-all"))
    fireEvent.change(r.getByTestId("waiting-search"), { target: { value: "two" } })
    await waitFor(() => expect(r.queryByTestId("decided-row-one")).toBeNull())
    expect(r.getByTestId("decided-row-two")).toBeTruthy()
  })
})

describe("Who decides", () => {
  const openTab = async () => {
    h.state.topics = [money, brand]
    const r = await draw([])
    fireEvent.click(r.getAllByText("Who decides")[0])
    await waitFor(() => expect(r.getByTestId("waiting-decider-t_money")).toBeTruthy())
    return r
  }
  const optionsOf = (el: HTMLElement) => Array.from(el.querySelectorAll("option"), (o) => o.value)

  it("[WAIT-AC-7] an admin changes it, and a reserved topic offers no agent", async () => {
    const r = await openTab()
    expect(optionsOf(r.getByTestId("waiting-decider-select-t_money"))).toEqual([
      "admins",
      "user:u1",
    ])
    fireEvent.change(r.getByTestId("waiting-decider-select-t_brand"), {
      target: { value: "agent:a1" },
    })
    await waitFor(() =>
      expect(h.client.decision.setDecider).toHaveBeenCalledWith(brand, {
        kind: "agent",
        agentId: "a1",
      }),
    )
  })

  it("[WAIT-AC-7] who may not change it only reads it", async () => {
    role("write")
    const r = await openTab()
    expect(r.queryByTestId("waiting-decider-select-t_brand")).toBeNull()
    expect(
      within(r.getByTestId("waiting-decider-t_brand")).getByText("Owner and admins"),
    ).toBeTruthy()
  })
})

describe("the way in", () => {
  it("[WAIT-AC-8] the sidebar has the number, and it goes down when one is answered", async () => {
    h.state.items = [decision, review]
    const r = renderWithTamagui(<WaitingEntry />)
    await waitFor(() => expect(r.getByTestId("navbar-waiting-count").textContent).toBe("2"))
    await answeredOnServer("dec_1")
    await waitFor(() => expect(r.getByTestId("navbar-waiting-count").textContent).toBe("1"))
    await answeredOnServer("n_r")
    await waitFor(() => expect(r.queryByTestId("navbar-waiting-count")).toBeNull())
    fireEvent.click(r.getByTestId("navbar-waiting"))
    expect(h.state.openWindow).toHaveBeenCalledWith("waiting", { workspaceId: "ws_1" }, false)
  })

  it("[WAIT-AC-8] it knows how many wait in another company", async () => {
    h.state.counts = { ws_1: 2, ws_2: 5 }
    const Counts = () => <i data-testid="other">{useWaitingCounts().ws_2}</i>
    const r = renderWithTamagui(<Counts />)
    await waitFor(() => expect(r.getByTestId("other").textContent).toBe("5"))
  })

  it("[WAIT-AC-9] a saved Pending Approvals window opens as this one", () => {
    const saved = {
      type: "pending-approvals",
      props: {},
      history: [{ type: "pending-approvals", props: {} }],
    }
    expect(migrateLegacyWindow(saved)).toEqual({
      type: "waiting",
      props: {},
      history: [{ type: "waiting", props: {} }],
    })
  })
})
