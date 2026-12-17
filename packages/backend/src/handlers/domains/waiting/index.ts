/**
 * Waiting domain — what waits for the signed-in person
 * (docs/specs/client/waiting-for-you.md).
 *
 * Actions: waiting.list · waiting.counts
 *
 * @spec WAIT-REQ-1, WAIT-REQ-8
 */
import type { WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import { z } from "zod"
import { canAccessWorkspace, getUserWorkspaceIds } from "../../../auth/workspace-access"
import { COLLECTIONS, collection } from "../../../db"
import type { WaitingService } from "../../../services/waiting/waiting-service"
import { HandlerError, type WsRouter } from "../../../ws-framework/WsRouter"

const ListInput = z.object({ workspaceId: z.string().min(1) })

/** The person's own workspaces, which may have no membership row, and the ones they are in. */
async function workspacesOf(db: Db, userId: string): Promise<string[]> {
  const [owned, joined] = await Promise.all([
    collection<{ workspaceId: string; ownerId: string; status: string }>(db, COLLECTIONS.workspaces)
      .find({ ownerId: userId, status: "active" }, { projection: { workspaceId: 1 } })
      .toArray(),
    getUserWorkspaceIds(db, userId),
  ])
  return [...new Set([...owned.map((w) => w.workspaceId), ...joined])]
}

export function register(router: WsRouter, db: Db, waiting: WaitingService): void {
  /** @spec WAIT-REQ-1 */
  router.register("waiting.list", async (ctx: WsHandlerContext, raw: unknown) => {
    const input = ListInput.safeParse(raw)
    if (!input.success) throw new HandlerError("INVALID_INPUT", "workspaceId is required")
    const { workspaceId } = input.data
    if (!(await canAccessWorkspace(db, ctx.userId, workspaceId)))
      throw new HandlerError("ACCESS_DENIED", "You do not have access to this workspace")
    return { items: await waiting.list(workspaceId, ctx.userId) }
  })

  /** Only numbers, of the workspaces of the person. @spec WAIT-REQ-8 */
  router.register("waiting.counts", async (ctx: WsHandlerContext) => ({
    counts: await waiting.counts(await workspacesOf(db, ctx.userId), ctx.userId),
  }))
}
