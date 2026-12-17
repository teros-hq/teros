/**
 * What happens to decisions when their workspace or conversation is deleted
 * (docs/specs/core/decisions.md).
 */
import type { Db } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import type { DecisionRecord } from "./decision-record"

export const CHANNEL_DELETED_DECIDED = "Conversation deleted"
export const CHANNEL_DELETED_RESULT = "The conversation was deleted before this was decided."

/** Close the open decisions of a conversation that is being deleted. @spec DECI-REQ-16 */
export async function closeDecisionsOfChannel(
  db: Db,
  channelId: string,
  actor: string,
  at: Date,
): Promise<number> {
  const result = await collection<DecisionRecord>(db, COLLECTIONS.decisions).updateMany(
    { "origin.channelId": channelId, status: "proposed" },
    {
      $set: {
        status: "rejected",
        answer: {
          value: null,
          decided: CHANNEL_DELETED_DECIDED,
          result: CHANNEL_DELETED_RESULT,
          rejected: true,
          by: { kind: "user", id: actor },
          at,
          settlesAt: at,
        },
        undelivered: false,
        resolvedAt: at,
        updatedAt: at,
      },
    },
  )
  return result.modifiedCount
}
