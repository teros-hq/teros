/** What happens to the requests of apps when a conversation is deleted. */
import type { Db, Filter, UpdateFilter } from "mongodb"
import { COLLECTIONS, collection } from "../../db"
import type { AppRequestRecord } from "./app-request-record"

/** Its agent asks no more; a request of nobody is closed. @spec PREQ-REQ-4 */
export async function dropAskersOfChannel(db: Db, channelId: string, at: Date): Promise<number> {
  const requests = collection<AppRequestRecord>(db, COLLECTIONS.appRequests)
  const { modifiedCount } = await requests.updateMany(
    { "askers.channelId": channelId } as Filter<AppRequestRecord>,
    {
      $pull: { askers: { channelId } },
      $set: { updatedAt: at },
    } as UpdateFilter<AppRequestRecord>,
  )
  await requests.updateMany(
    { status: "open", askers: { $size: 0 } } as Filter<AppRequestRecord>,
    { $set: { status: "closed", resolvedAt: at } },
  )
  return modifiedCount
}
