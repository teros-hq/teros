/**
 * DecisionApi — what a person does with the decisions of a workspace
 * (docs/specs/core/decisions.md).
 */
import type {
  DecisionCard,
  DecisionDecider,
  DecisionStatus,
  DecisionTopic,
  DecisionValue,
} from "@teros/shared"
import type { Transport } from "./transport/types"

export interface DecisionRef {
  workspaceId: string
  decisionId: string
}

export interface DecisionWords {
  text: string
  audio?: { data: string; mimeType: string; seconds: number }
  files: { name: string; url: string }[]
}

type One = Promise<{ decision: DecisionCard }>

export class DecisionApi {
  constructor(private transport: Transport) {}

  /** @spec DECI-REQ-7, DECI-REQ-8 */
  list(input: {
    workspaceId: string
    status: DecisionStatus[]
    nodeId?: string
    topic?: string
    text?: string
  }): Promise<{ decisions: DecisionCard[] }> {
    return this.transport.request("decision.list", { ...input })
  }

  /** @spec DECI-REQ-12 */
  get(ref: DecisionRef): One {
    return this.transport.request("decision.get", { ...ref })
  }

  /** @spec DECI-REQ-2, DECI-REQ-14 */
  answer(ref: DecisionRef, value: DecisionValue): One {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
    return this.transport.request("decision.answer", { ...ref, value, timeZone })
  }

  /** A voice note is transcribed before the answer comes back. @spec DECI-REQ-13 */
  say(ref: DecisionRef, words: DecisionWords): One {
    return this.transport.request("decision.say", { ...ref, ...words }, { timeout: 60_000 })
  }

  /** @spec DECI-REQ-14 */
  undo(ref: DecisionRef): One {
    return this.transport.request("decision.undo", { ...ref })
  }

  /** @spec WAIT-REQ-7 */
  topics(workspaceId: string): Promise<{ topics: DecisionTopic[] }> {
    return this.transport.request("decision.topics", { workspaceId })
  }

  /** Only the owner and admins. @spec WAIT-REQ-7, DECI-REQ-5 */
  setDecider(
    topic: DecisionTopic,
    decider: DecisionDecider | null,
  ): Promise<{ topic: DecisionTopic }> {
    return this.transport.request("decision.save-topic", { ...topic, decider })
  }
}
