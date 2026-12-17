/**
 * AppRequestApi — what a person does with the apps their agents ask for
 * (docs/specs/core/requests.md).
 */
import type { AppRequestCard } from "@teros/shared"
import type { DecisionWords } from "./DecisionApi"
import type { Transport } from "./transport/types"

export interface AppRequestRef {
  workspaceId: string
  requestId: string
}

type One = Promise<{ request: AppRequestCard }>

/** @spec PREQ-REQ-6 */
export class AppRequestApi {
  constructor(private transport: Transport) {}

  get(ref: AppRequestRef): One {
    return this.transport.request("app-request.get", { ...ref })
  }

  /** The open ones a task waits for. */
  ofTask(workspaceId: string, nodeId: string): Promise<{ requestIds: string[] }> {
    return this.transport.request("app-request.of-task", { workspaceId, nodeId })
  }

  /** The button of the card. `appId`: the account, when there are several. @spec PREQ-REQ-7 */
  press(ref: AppRequestRef, appId?: string): One {
    return this.transport.request(
      "app-request.press",
      { ...ref, ...(appId ? { appId } : {}) },
      { timeout: 60_000 },
    )
  }

  /** "Not now". @spec PREQ-REQ-9 */
  refuse(ref: AppRequestRef): One {
    return this.transport.request("app-request.refuse", { ...ref })
  }

  /** @spec PREQ-REQ-9 */
  say(ref: AppRequestRef, words: DecisionWords): One {
    return this.transport.request("app-request.say", { ...ref, ...words }, { timeout: 60_000 })
  }
}
