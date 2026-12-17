import { DECISION_ANSWERED_EVENT } from "@teros/shared"
import { describe, expect, it, vi } from "vitest"
import "../../i18n"
import type { Message } from "../../store/chatStore"
import { renderWithTamagui } from "../../test/renderWithTamagui"

// Both pull native modules; the notice needs neither.
vi.mock("expo-router", () => ({ useRouter: () => ({}), router: {} }))
vi.mock("../chat/bubbles", () => ({
  useChatPane: () => ({ width: 1200, compact: false, narrow: false }),
}))

import { MessageBubble } from "../MessageBubble"

describe("the notice of a decision in the conversation", () => {
  it("[DECI-AC-4] says who decided, the question and the answer, without the id and not as their words", () => {
    const message = {
      id: "msg_1",
      channelId: "ch_1",
      sender: "user",
      senderInfo: { type: "user", id: "user_pablo", name: "Pablo" },
      timestamp: new Date(),
      content: {
        type: "event",
        eventType: DECISION_ANSWERED_EVENT,
        eventData: {
          by: { id: "user_pablo", name: "Pablo" },
          decisions: [
            { decisionId: "dec_1", question: "How much a month?", decided: "150 € a month" },
            { decisionId: "dec_2", question: "Which font?", decided: "Satoshi" },
          ],
        },
      },
    } as Message
    const r = renderWithTamagui(<MessageBubble message={message} />)
    const notice = r.getByTestId("decision-notice")
    expect(notice.textContent).toContain("Pablo has decided")
    expect(notice.textContent).toContain("How much a month?150 € a month")
    expect(notice.textContent).toContain("Which font?Satoshi")
    expect(r.container.textContent).not.toContain("dec_1")
    expect(r.container.textContent).not.toContain(DECISION_ANSWERED_EVENT)
  })
})
