/**
 * Which conversations are task conversations
 * (docs/specs/todo/autoplay/spec.md, TODOAP-REQ-19): the max-steps block of
 * the conversation runtime exempts progress-note and completion tools, resets
 * the counter and uses the runner message only in a conversation that runs or
 * reviews a task — a task node of its workspace has it as `channelId` or as
 * `reviewChannelId`.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db) with the declared
 * indexes of the task nodes.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test"
import { type Db, MongoClient } from "mongodb"
import { COLLECTIONS } from "../../src/db"
import { ensureCollectionIndexes } from "../../src/db/indexes"
import { taskOfConversation } from "../../src/handlers/message/todo-running"

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://localhost:27017"
const DB_NAME = `teros_todo_task_conv_test_${Date.now()}`

const WS = "ws_tc_1"
const OTHER_WS = "ws_tc_2"

let client: MongoClient
let db: Db

function task(
  nodeId: string,
  workspaceId: string,
  channelId: string | null,
  reviewChannelId: string | null,
) {
  const now = Date.now()
  return {
    nodeId,
    workspaceId,
    parentId: null,
    text: nodeId,
    position: 0,
    channelId,
    reviewChannelId,
    createdAt: now,
    updatedAt: now,
  }
}

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI)
  await client.connect()
  db = client.db(DB_NAME)
  await ensureCollectionIndexes(db.collection(COLLECTIONS.todoNodes), COLLECTIONS.todoNodes)
  await db.collection("todo_nodes").insertMany([
    // A task worked in ch_work and reviewed in ch_review.
    task("t_1", WS, "ch_work", "ch_review"),
    // A task nobody has started.
    task("t_2", WS, null, null),
    // A task of another workspace.
    task("t_3", OTHER_WS, "ch_other_ws", null),
  ])
})

afterAll(async () => {
  await db.dropDatabase()
  await client.close()
})

describe("taskOfConversation (TODOAP-REQ-19)", () => {
  it("[TODOAP-AC-54] the conversation that runs a task is a task conversation", async () => {
    expect(await taskOfConversation(db, WS, "ch_work")).toEqual({ id: "t_1" })
  })

  it("[TODOAP-AC-54] the conversation that reviews a task is a task conversation", async () => {
    expect(await taskOfConversation(db, WS, "ch_review")).toEqual({ id: "t_1" })
  })

  it("[TODOAP-AC-54] an ordinary conversation is not a task conversation", async () => {
    expect(await taskOfConversation(db, WS, "ch_chat")).toBeNull()
  })

  it("[TODOAP-AC-54] a task of another workspace does not make the conversation a task conversation", async () => {
    expect(await taskOfConversation(db, WS, "ch_other_ws")).toBeNull()
    expect(await taskOfConversation(db, OTHER_WS, "ch_other_ws")).toEqual({ id: "t_3" })
  })

  it("[TODOAP-AC-54] the lookup is served by the workspace-prefixed indexes on channelId and reviewChannelId", async () => {
    const plan = await db
      .collection("todo_nodes")
      .find({
        $or: [
          { workspaceId: WS, channelId: "ch_work" },
          { workspaceId: WS, reviewChannelId: "ch_work" },
        ],
      })
      .explain("queryPlanner")
    const text = JSON.stringify(plan.queryPlanner.winningPlan)
    expect(text).toContain("workspaceId_1_channelId_1")
    expect(text).toContain("workspaceId_1_reviewChannelId_1")
    expect(text).not.toContain("COLLSCAN")
  })
})
