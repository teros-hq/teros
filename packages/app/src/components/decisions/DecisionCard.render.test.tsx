import type { DecisionCard as Decision, DecisionAsk } from "@teros/shared"
import { act, fireEvent, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import "../../i18n"
import { renderWithTamagui } from "../../test/renderWithTamagui"

const h = vi.hoisted(() => {
  const listeners = new Map<string, Set<(e: unknown) => void>>()
  const state = {
    decision: null as unknown,
    composer: null as null | {
      onSend: (...a: unknown[]) => Promise<{ success: boolean }>
      placeholder: string
    },
  }
  const api = {
    get: vi.fn(async () => ({ decision: state.decision })),
    answer: vi.fn(async () => ({ decision: state.decision })),
    say: vi.fn(async () => ({ decision: state.decision })),
    undo: vi.fn(async () => ({ decision: state.decision })),
  }
  const client = {
    decision: api,
    on: (name: string, fn: (e: unknown) => void) => {
      listeners.set(name, (listeners.get(name) ?? new Set()).add(fn))
    },
    off: (name: string, fn: (e: unknown) => void) => listeners.get(name)?.delete(fn),
    workspace: {
      listWorkspaceApps: async () => ({
        apps: [{ appId: "app_tasks", mcaId: "mca.teros.todo-list" }],
      }),
    },
  }
  const emit = (name: string, e: unknown) => {
    for (const fn of listeners.get(name) ?? []) fn(e)
  }
  return { state, api, client, emit, openWindow: vi.fn() }
})

vi.mock("../../services/terosClientSingleton", () => ({ getTerosClient: () => h.client }))
vi.mock("../../store/tilingStore", () => ({
  useTilingStore: Object.assign(() => undefined, {
    getState: () => ({ openWindow: h.openWindow }),
  }),
}))
vi.mock("../../hooks/chat/useChatInput", () => ({
  audioToBase64: async () => ({ base64Data: "QQ==", mimeType: "audio/webm" }),
}))
vi.mock("../chat/bubbles/VoiceBubble", () => ({ formatDuration: (s: number) => `0:0${s}` }))
vi.mock("../InputComposer", () => ({
  InputComposer: (props: NonNullable<typeof h.state.composer>) => {
    h.state.composer = props
    return <div data-testid="composer">{props.placeholder}</div>
  },
}))

import { useMessageTargetStore } from "../../store/messageTargetStore"
import { proposedDecision } from "./proposedDecision"
import { DecisionCard } from "./DecisionCard"

const YES_NO: DecisionAsk = {
  kind: "yes-no",
  yes: { label: "Yes, give it the key", result: "Done. Bruno does it today." },
  no: { label: "No, by hand", result: "Fine. By hand." },
  recommended: "no",
}

function decision(extra: Partial<Decision> = {}): Decision {
  return {
    decisionId: "dec_1",
    workspaceId: "ws_1",
    workspaceName: "Noting",
    status: "proposed",
    question: "Do changes go out on their own?",
    context: "Somebody uploads them by hand today.",
    ask: YES_NO,
    piece: null,
    documents: [],
    irreversible: false,
    topic: null,
    proposer: { kind: "agent", id: "agent_1", name: "Bruno", role: "product", avatarUrl: null },
    origin: {
      kind: "task",
      title: "Deploy",
      channelId: "ch_1",
      messageId: "msg_1",
      nodeId: "node_1",
    },
    talk: [],
    agentReading: false,
    answer: null,
    discarded: [],
    replaces: null,
    replacedBy: null,
    canAnswer: true,
    createdAt: 1,
    resolvedAt: null,
    ...extra,
  }
}

const answered = (extra: Partial<NonNullable<Decision["answer"]>> = {}): Decision["answer"] => ({
  value: "no",
  decided: "No, by hand",
  result: "Fine. By hand.",
  by: { kind: "user", id: "u1", name: "Ana" },
  at: 1_000,
  settlesAt: 31_000,
  ...extra,
})

async function draw(d: Decision, place: "window" | "conversation" | "task" = "window") {
  h.state.decision = d
  const r = renderWithTamagui(<DecisionCard workspaceId="ws_1" decisionId="dec_1" place={place} />)
  await waitFor(() => expect(r.getByTestId("decision-card")).toBeTruthy())
  return r
}

const REF = { workspaceId: "ws_1", decisionId: "dec_1" }
const violet = (el: HTMLElement) => getComputedStyle(el).backgroundColor === "rgb(111, 39, 255)"

beforeEach(() => {
  vi.clearAllMocks()
  h.state.composer = null
  useMessageTargetStore.setState({ targets: {} })
})

describe("the controls of each kind", () => {
  it("[DECI-AC-11] yes or no: a recommended no is the violet button, and one press answers", async () => {
    const r = await draw(decision())
    expect(violet(r.getByTestId("decision-no"))).toBe(true)
    expect(violet(r.getByTestId("decision-yes"))).toBe(false)
    fireEvent.click(r.getByTestId("decision-yes"))
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, "yes"))
  })

  const price = (label: string) => ({
    label,
    detail: `${label} detail`,
    result: label,
    confirm: `Set ${label}`,
  })

  it("[DECI-AC-11] pick one of two: each is a button and one press answers", async () => {
    const r = await draw(
      decision({
        ask: { kind: "pick-one", options: [price("20"), price("10")], recommended: "10" },
      }),
    )
    const [twenty, ten] = r.getAllByTestId("decision-option")
    expect([violet(twenty), violet(ten)]).toEqual([false, true])
    expect(r.queryByTestId("decision-confirm")).toBeNull()
    fireEvent.click(twenty)
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, "20"))
  })

  it("[DECI-AC-11] pick one of three: pressing another only marks it and changes the button", async () => {
    const r = await draw(
      decision({
        ask: { kind: "pick-one", options: ["20", "10", "0"].map(price), recommended: "20" },
      }),
    )
    const options = r.getAllByRole("radio")
    const marked = () => options.map((o) => o.getAttribute("aria-checked"))
    expect(marked()).toEqual(["true", "false", "false"])
    expect(options.some(violet)).toBe(false)
    expect(r.getByTestId("decision-confirm").textContent).toBe("Set 20")
    fireEvent.click(options[1])
    expect(marked()).toEqual(["false", "true", "false"])
    expect(h.api.answer).not.toHaveBeenCalled()
    expect(r.getByTestId("decision-confirm").textContent).toBe("Set 10")
    fireEvent.click(r.getByTestId("decision-confirm"))
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, "10"))
  })

  it("[DECI-AC-11] pick several: over the maximum it cannot be confirmed", async () => {
    const r = await draw(
      decision({
        ask: {
          kind: "pick-several",
          options: ["A", "B", "C"].map((label) => ({ label, detail: label })),
          recommended: ["B"],
          max: 2,
          confirm: "Show {} parts",
          confirmOne: "Show 1 part",
          result: "{} parts.",
        },
      }),
    )
    const [a, , c] = r.getAllByTestId("decision-option")
    const confirm = r.getByTestId("decision-confirm")
    expect(confirm.textContent).toBe("Show 1 part")
    fireEvent.click(c)
    fireEvent.click(a)
    expect(confirm.textContent).toBe("1 too many")
    fireEvent.click(confirm)
    expect(h.api.answer).not.toHaveBeenCalled()
    fireEvent.click(c)
    fireEvent.click(confirm)
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, ["A", "B"]))
  })

  it("[DECI-AC-11] amount: it says what the number means and stops at the limits", async () => {
    const r = await draw(
      decision({
        ask: {
          kind: "amount",
          recommended: 60,
          min: 10,
          max: 70,
          step: 10,
          unit: "€ a month",
          means: { text: "About {} recordings.", times: 20, plus: 0 },
          confirm: "Set {} €",
          result: "The limit is {} €.",
        },
      }),
    )
    const more = r.getByLabelText("More")
    fireEvent.click(more)
    fireEvent.click(more)
    expect(r.getByTestId("decision-confirm").textContent).toBe("Set 70 €")
    fireEvent.change(r.getByTestId("decision-amount"), { target: { value: "900" } })
    expect(r.getByTestId("decision-means").textContent).toBe("It has to be between 10 and 70.")
    fireEvent.change(r.getByTestId("decision-amount"), { target: { value: "30" } })
    expect(r.getByTestId("decision-means").textContent).toBe("About 600 recordings.")
    fireEvent.click(r.getByTestId("decision-confirm"))
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, 30))
  })

  it("[DECI-AC-11] order: the arrows change it", async () => {
    const r = await draw(
      decision({
        ask: {
          kind: "order",
          items: ["One", "Two", "Three"].map((label) => ({ label, detail: label })),
          confirm: "Follow this order",
          result: "Starting with {}.",
        },
      }),
    )
    fireEvent.click(r.getByLabelText("Move up: Three"))
    fireEvent.click(r.getByTestId("decision-confirm"))
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledWith(REF, ["One", "Three", "Two"]))
  })
})

describe("what the card shows", () => {
  it("[WAIT-AC-11] an answer that goes outside is held: a click does nothing", async () => {
    const ask: DecisionAsk = {
      ...YES_NO,
      yes: { label: "Send it", result: "Sent.", outside: true },
    }
    const { getByTestId } = await draw(decision({ ask }))
    const yes = getByTestId("decision-yes")
    expect(yes.textContent).toContain("Hold to send it")
    fireEvent.click(yes)
    fireEvent.pointerDown(yes, { button: 0 })
    fireEvent.pointerUp(yes)
    expect(h.api.answer).not.toHaveBeenCalled()
    fireEvent.pointerDown(yes, { button: 0 })
    await waitFor(() => expect(h.api.answer).toHaveBeenCalledTimes(1), { timeout: 2500 })
    fireEvent.pointerUp(yes)
  })

  it("[DECI-AC-12] its company, who asks, and links that open the right place", async () => {
    const r = await draw(
      decision({ documents: [{ title: "Security plan", target: "/workspace/security.pdf" }] }),
    )
    expect(r.getByText("Noting")).toBeTruthy()
    expect(r.getByText("Bruno, product")).toBeTruthy()
    fireEvent.click(r.getByTestId("decision-document"))
    expect(h.openWindow).toHaveBeenCalledWith(
      "file-viewer",
      { filePath: "/workspace/security.pdf", workspaceId: "ws_1" },
      false,
    )
    fireEvent.click(r.getByTestId("decision-origin"))
    await waitFor(() =>
      expect(h.openWindow).toHaveBeenCalledWith(
        "todo-node",
        { workspaceId: "ws_1", appId: "app_tasks", nodeId: "node_1" },
        false,
      ),
    )
  })

  it("[DECI-AC-12] a conversation opens at the message the question comes from", async () => {
    const r = await draw(
      decision({
        origin: {
          kind: "conversation",
          title: "Chat",
          channelId: "ch_1",
          messageId: "msg_1",
          nodeId: null,
        },
      }),
    )
    fireEvent.click(r.getByTestId("decision-origin"))
    await waitFor(() =>
      expect(h.openWindow).toHaveBeenCalledWith("chat", { channelId: "ch_1" }, false),
    )
    expect(useMessageTargetStore.getState().targets).toEqual({ ch_1: "msg_1" })
  })

  it("[DECI-AC-12] without an origin the person may open, there is no link", async () => {
    const r = await draw(decision({ origin: null }))
    expect(r.queryByTestId("decision-origin")).toBeNull()
  })
})

describe("something else", () => {
  it("[DECI-AC-13] the Composer replaces the controls and sends a voice note", async () => {
    const r = await draw(decision())
    expect(r.queryByTestId("composer")).toBeNull()
    fireEvent.click(r.getByTestId("decision-something-else"))
    expect(r.getByTestId("composer").textContent).toBe("Tell Bruno what to do")
    expect(r.queryByTestId("decision-yes")).toBeNull()

    h.state.decision = decision({
      agentReading: true,
      talk: [
        {
          from: "person",
          id: "u1",
          name: "Ana",
          text: "Yes, checked twice",
          audio: { url: "/a", seconds: 4 },
          files: [],
          at: 5,
        },
      ],
    })
    await act(async () => {
      await h.state.composer?.onSend("", { blob: new Blob(["A"]), duration: 4 })
    })
    expect(h.api.say).toHaveBeenCalledWith(REF, {
      text: "",
      audio: { data: "QQ==", mimeType: "audio/webm", seconds: 4 },
      files: [],
    })
    expect(r.getByText("Yes, checked twice")).toBeTruthy()
    expect(r.getByText("0:04")).toBeTruthy()
    expect(r.getByText("Bruno is listening to it…")).toBeTruthy()
  })

  it("[DECI-AC-13] words that could not be sent leave the Composer open and say so", async () => {
    const r = await draw(decision())
    fireEvent.click(r.getByTestId("decision-something-else"))
    h.api.say.mockRejectedValueOnce(new Error("down"))
    let sent: { success: boolean } | undefined
    await act(async () => {
      sent = await h.state.composer?.onSend("Wait")
    })
    expect(sent).toEqual({ success: false })
    expect(r.getByTestId("composer")).toBeTruthy()
    expect(r.getByRole("alert").textContent).toBe("It could not be saved. Try again.")
  })
})

describe("after deciding", () => {
  it("[DECI-AC-14] it says what will happen and can be undone until it takes effect", async () => {
    const r = await draw(decision({ answer: answered() }))
    expect(r.getByText("Fine. By hand.")).toBeTruthy()
    h.state.decision = decision()
    fireEvent.click(r.getByTestId("decision-undo"))
    await waitFor(() => expect(r.getByTestId("decision-yes")).toBeTruthy())
    expect(h.api.undo).toHaveBeenCalledWith(REF)
  })

  it("[DECI-AC-14] one that cannot be reversed says when it takes effect", async () => {
    const r = await draw(
      decision({
        irreversible: true,
        answer: answered({ settlesAt: new Date().setHours(33, 0, 0, 0) }),
      }),
    )
    expect(r.getByTestId("decision-undo-time").textContent).toMatch(
      /^You can undo it until tomorrow at 9:00/,
    )
    expect(r.getByTestId("decision-undo")).toBeTruthy()
  })

  it("[DECI-AC-14] it counts the seconds left, and says when it can no longer be undone", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    try {
      const at = Date.now()
      const answer = answered({ at, settlesAt: at + 30_000 })
      const r = await draw(decision({ answer }))
      const time = () => r.getByTestId("decision-undo-time").textContent
      expect(time()).toBe("You can undo it: 30 seconds left.")
      act(() => void vi.advanceTimersByTime(29_000))
      expect(time()).toBe("You can undo it: 1 second left.")
      expect(r.queryByTestId("decision-locked")).toBeNull()
      h.state.decision = decision({ status: "rejected", answer })
      await act(async () => h.emit("decision.changed", REF))
      expect(r.getByTestId("decision-locked").textContent).toBe("It can no longer be undone")
      expect(r.queryByTestId("decision-undo")).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  const texts = (els: HTMLElement[]) => els.map((e) => e.textContent)

  it("[DECI-AC-14] only what was chosen stays, and More info shows the rest", async () => {
    const r = await draw(
      decision({
        status: "approved",
        documents: [{ title: "Unpaid bills", target: "/workspace/bills.pdf" }],
        ask: {
          kind: "pick-several",
          options: ["A", "B", "C"].map((label) => ({ label, detail: "owes" })),
          recommended: ["B"],
          confirm: "Stop {}",
          confirmOne: "Stop 1",
          result: "{} stop.",
        },
        answer: answered({ value: ["A", "C"], decided: "A, C" }),
      }),
    )
    expect(r.getByRole("heading").textContent).toBe("Do changes go out on their own?")
    expect(texts(r.getAllByTestId("decision-chosen"))).toEqual(["Aowes", "Cowes"])
    expect(r.queryByTestId("decision-left-out")).toBeNull()
    expect(r.queryByText("Somebody uploads them by hand today.")).toBeNull()
    expect(r.queryByTestId("decision-document")).toBeNull()
    fireEvent.click(r.getByTestId("decision-more"))
    expect(texts(r.getAllByTestId("decision-left-out"))).toEqual(["Bowes"])
    expect(r.getByText("Somebody uploads them by hand today.")).toBeTruthy()
    expect(r.getByTestId("decision-document")).toBeTruthy()
  })

  it("[DECI-AC-14] decided in the person's words, it shows what was understood", async () => {
    const r = await draw(
      decision({ status: "approved", answer: answered({ value: null, decided: "Checked twice" }) }),
    )
    expect(texts(r.getAllByTestId("decision-chosen"))).toEqual(["Checked twice"])
    fireEvent.click(r.getByTestId("decision-more"))
    expect(texts(r.getAllByTestId("decision-left-out"))).toEqual([
      "Yes, give it the key",
      "No, by hand",
    ])
  })

  it("[DECI-AC-14] a replaced one is no longer valid and shows the new one", async () => {
    const r = await draw(decision({ status: "replaced", replacedBy: "dec_2", answer: answered() }))
    expect(r.getByText("No longer valid: a newer one replaces it.")).toBeTruthy()
    h.state.decision = decision({ decisionId: "dec_2", question: "And now?" })
    fireEvent.click(r.getByTestId("decision-show-new"))
    await waitFor(() => expect(r.getByText("And now?")).toBeTruthy())
    expect(h.api.get).toHaveBeenCalledWith({ workspaceId: "ws_1", decisionId: "dec_2" })
  })

  it("[DECI-AC-8] answered in one place, the card closes in the others", async () => {
    const r = await draw(decision())
    h.state.decision = decision({ status: "approved", answer: answered(), resolvedAt: 31_000 })
    await act(async () => h.emit("decision.changed", REF))
    await waitFor(() => expect(r.getByText(/^Ana, /)).toBeTruthy())
    expect(r.queryByTestId("decision-undo")).toBeNull()
    expect(r.queryByTestId("decision-yes")).toBeNull()
  })
})

it("[PREQ-AC-11] a question has its card from Requests and from before the move, and from no other app", () => {
  const output = JSON.stringify({ workspaceId: "ws_1", decisionId: "dec_1" })
  const ref = { workspaceId: "ws_1", decisionId: "dec_1" }
  const toolName = "requests_decision-propose"
  expect(proposedDecision({ mcaId: "mca.teros.requests", toolName, output })).toEqual(ref)
  expect(proposedDecision({ toolName: "decision-propose", output })).toEqual(ref)
  expect(proposedDecision({ mcaId: "mca.other", toolName, output })).toBeNull()
  expect(
    proposedDecision({ mcaId: "mca.teros.requests", toolName: "requests_decision-read", output }),
  ).toBeNull()
})
