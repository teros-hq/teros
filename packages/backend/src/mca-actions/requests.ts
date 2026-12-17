/**
 * requests actions — what the Requests app does for an agent
 * (docs/specs/core/requests.md).
 *
 * The app holds no data. Who asks and from where comes from the grant of the
 * call, never from its body: the app cannot ask in the name of another agent,
 * and there is no action to answer for a person. @spec PREQ-REQ-1
 */
import { z } from "zod"
import { AppRequestError } from "../services/app-requests/app-request-record"
import { DecisionError } from "../services/decisions/decision-record"
import { DECISION_TOOLS, runDecisionTool } from "../services/decisions/decision-tools"
import { McaActionError } from "./errors"
import {
  getMcaActionDeps,
  type McaActionCapability,
  type McaActionCtx,
  type McaActionHandler,
} from "./index"

export const REQUESTS_MCA_ID = "mca.teros.requests"

function placeOf(ctx: McaActionCtx): { channelId: string; agentId: string } {
  const { channelId, agentId } = ctx.caller ?? {}
  if (!channelId || !agentId)
    throw new McaActionError("FORBIDDEN", "Only an agent asks, from a conversation", 403)
  return { channelId, agentId }
}

/** @spec PREQ-REQ-11 */
const decisionAction =
  (tool: string): McaActionHandler =>
  async (ctx, _db, body) => {
    const place = placeOf(ctx)
    const { workspaceId, messageId = null } = ctx.caller ?? {}
    if (!workspaceId) throw new McaActionError("FORBIDDEN", "Decisions belong to a workspace", 403)
    const { decisions } = getMcaActionDeps()
    if (!decisions) throw new McaActionError("UNAVAILABLE", "Decisions are not available yet", 503)
    try {
      return await runDecisionTool(decisions, { ...place, workspaceId, messageId }, tool, body)
    } catch (e) {
      // The code goes in the words: it is what the agent reads.
      if (e instanceof DecisionError)
        throw new McaActionError(e.code, `${e.code}. ${e.message}`, 400)
      if (e instanceof z.ZodError) {
        const issues = e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
        throw new McaActionError("INVALID_INPUT", `INVALID_INPUT. ${issues}`, 400)
      }
      throw e
    }
  }

export const requestsCapability: McaActionCapability = {
  mcaId: REQUESTS_MCA_ID,
  actions: {
    ping: async () => ({ ok: true }),
    ...Object.fromEntries(
      Object.values(DECISION_TOOLS).map((name) => [name, decisionAction(name)]),
    ),

    /** @spec PREQ-REQ-2 */
    async "request-app"(ctx, _db, body) {
      const place = placeOf(ctx)
      const { appRequests } = getMcaActionDeps()
      if (!appRequests)
        throw new McaActionError("UNAVAILABLE", "Requests are not available yet", 503)
      try {
        const asked = await appRequests.ask(place, { app: body.app, reason: body.reason })
        if (asked.status === "usable")
          return {
            status: "usable",
            message: `You can already use ${asked.app}. Use it; nobody was asked.`,
          }
        if (asked.status === "unavailable")
          return {
            status: "unavailable",
            message: `Teros does not have "${String(body.app)}". Nobody was asked. Tell the person if it matters, or look for another way.`,
          }
        const { request } = asked
        return {
          status: "requested",
          workspaceId: request.workspaceId,
          requestId: request.askers.find((a) => a.channelId === place.channelId)?.asked,
          app: request.appName,
          message:
            `The person sees a card to give you ${request.appName}. You will be told how it ends: ` +
            "do nothing that needs the app until then, do not ask for it in words, and do not say it is installed or connected. " +
            "If nothing else is left to do, end your turn.",
        }
      } catch (e) {
        if (e instanceof AppRequestError) throw new McaActionError(e.code, e.message, 400)
        throw e
      }
    },
  },
}
