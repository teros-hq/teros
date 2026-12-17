/**
 * WaitingApi — what waits for the signed-in person
 * (docs/specs/client/waiting-for-you.md).
 */
import type { WaitingItem } from "@teros/shared"
import type { Transport } from "./transport/types"

export class WaitingApi {
  constructor(private transport: Transport) {}

  /** @spec WAIT-REQ-1 */
  list(workspaceId: string): Promise<{ items: WaitingItem[] }> {
    return this.transport.request("waiting.list", { workspaceId })
  }

  /** How many wait in each workspace of the person. @spec WAIT-REQ-8 */
  counts(): Promise<{ counts: Record<string, number> }> {
    return this.transport.request("waiting.counts", {})
  }
}
