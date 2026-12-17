/**
 * App requests domain — what a signed-in person does with the apps their agents
 * ask for (docs/specs/core/requests.md).
 *
 * Actions: app-request.get · app-request.of-task · app-request.press ·
 * app-request.refuse · app-request.say
 *
 * @spec PREQ-REQ-5, PREQ-REQ-6, PREQ-REQ-7, PREQ-REQ-9
 */
import type { UserId, WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import { z } from "zod"
import { canAccessWorkspace } from "../../../auth/workspace-access"
import { AppRequestError } from "../../../services/app-requests/app-request-record"
import type { AppRequestService } from "../../../services/app-requests/app-request-service"
import { HandlerError, type WsRouter } from "../../../ws-framework/WsRouter"

export interface AppRequestDomainDeps {
  db: Db
  requests: AppRequestService
  keepVoiceNote(
    userId: UserId,
    data: string,
    mimeType: string,
  ): Promise<{ url: string; text: string }>
}

const id = z.string().min(1)
const one = z.object({ workspaceId: id, requestId: id })
const Inputs = {
  ofTask: z.object({ workspaceId: id, nodeId: id }),
  press: one.extend({ appId: id.optional() }),
  say: one.extend({
    text: z.string(),
    audio: z.object({ data: id, mimeType: id, seconds: z.number().nonnegative() }).optional(),
    files: z.array(z.object({ name: id, url: id })),
  }),
}

/** @spec PREQ-REQ-6 */
export function register(
  router: WsRouter,
  { db, requests, keepVoiceNote }: AppRequestDomainDeps,
): void {
  const on = <S extends z.ZodType<{ workspaceId: string }>>(
    action: string,
    schema: S,
    run: (userId: string, data: z.infer<S>) => Promise<unknown>,
  ) =>
    router.register(action, async (ctx: WsHandlerContext, raw: unknown) => {
      const parsed = schema.safeParse(raw)
      if (!parsed.success)
        throw new HandlerError(
          "INVALID_INPUT",
          parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        )
      if (!(await canAccessWorkspace(db, ctx.userId, parsed.data.workspaceId)))
        throw new HandlerError("ACCESS_DENIED", "You do not have access to this workspace")
      try {
        return await run(ctx.userId, parsed.data)
      } catch (e) {
        if (e instanceof AppRequestError) throw new HandlerError(e.code, e.message)
        throw e
      }
    })

  on("app-request.get", one, async (userId, d) => ({
    request: await requests.card(
      await requests.get(d.workspaceId, d.requestId, userId),
      userId,
    ),
  }))
  on("app-request.of-task", Inputs.ofTask, async (userId, d) => ({
    requestIds: (await requests.ofTask(d.workspaceId, d.nodeId, userId)).map((r) => r.requestId),
  }))
  on("app-request.press", Inputs.press, async (userId, d) => ({
    request: await requests.card(
      await requests.press(d.workspaceId, d.requestId, userId, d.appId),
      userId,
    ),
  }))
  on("app-request.refuse", one, async (userId, d) => ({
    request: await requests.card(
      await requests.refuse(d.workspaceId, d.requestId, userId),
      userId,
    ),
  }))
  on("app-request.say", Inputs.say, async (userId, d) => {
    // Nothing is kept or transcribed for somebody who may not answer.
    await requests.openFor(d.workspaceId, d.requestId, userId)
    const note = d.audio
      ? await keepVoiceNote(userId as UserId, d.audio.data, d.audio.mimeType)
      : null
    const answered = await requests.say(d.workspaceId, d.requestId, userId, {
      text: note ? note.text : d.text,
      ...(note && d.audio ? { audio: { url: note.url, seconds: d.audio.seconds } } : {}),
      files: d.files,
    })
    return { request: await requests.card(answered, userId) }
  })
}
