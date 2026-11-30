import type { WsHandler } from "@teros/shared"
import { isCloudEdition, NOT_AVAILABLE_IN_EDITION } from "@teros/shared"
import { HandlerError, type WsRouter } from "../../ws-framework/WsRouter"

export const CLOUD_ONLY_ACTIONS: ReadonlySet<string> = new Set([
  "admin-api.agent-usage-tokens-per-hour",
  "admin-api.agent-usage-list-sessions",
  "admin-api.agent-usage-tool-executions-list",
  "admin-api.agent-usage-list-accessible-entities",
  "admin-api.agent-usage-model-health",
  "admin-api.agent-usage-model-health-timeseries",
  "admin-api.agent-usage-upstream-errors",
  "admin-api.agent-usage-in-flight",
  "admin-api.agent-usage-session-detail",
  "admin-api.agent-usage-health",
  "admin-api.latitude-signals-list",
  "admin-api.feedback-list",
  "admin-api.feedback-get",
  "admin-api.feedback-update-status",
  "admin-api.feedback-set-priority",
  "admin-api.feedback-add-update",
  "admin-api.feedback-stats",
  "admin.list-teros-provider-configs",
  "admin.create-teros-provider-config",
  "admin.update-teros-provider-config",
  "admin.delete-teros-provider-config",
  "admin.teros-upstreams",
  "admin.test-teros-size",
  "admin.list-access-requests",
  "admin.resolve-access-request",
  "admin.list-billing-teams",
  "admin.get-team-members",
  "admin.create-billing-team",
  "admin.update-billing-team",
  "admin.delete-billing-team",
  "admin-api.feature-flags-update",
  "admin-api.feature-flags-reset-default",
  "admin-api.feature-flags-set-override",
  "admin-api.feature-flags-delete-override",
  "admin-api.feature-flags-set-rollout",
  "admin-api.feature-flags-clear-rollout",
  "featureFlags.update",
  "featureFlags.resetDefault",
  "featureFlags.setOverride",
  "featureFlags.deleteOverride",
])

export function cloudOnlyHandler(
  action: string,
  handler: WsHandler<any, any>,
  isCloud: () => boolean = isCloudEdition,
): WsHandler<any, any> {
  return async (ctx, data) => {
    if (!isCloud()) {
      throw new HandlerError(
        NOT_AVAILABLE_IN_EDITION,
        `'${action}' is only available on Teros cloud; this self-hosted install does not offer it.`,
      )
    }
    return handler(ctx, data)
  }
}

export function selfHostedOnlyHandler(
  action: string,
  handler: WsHandler<any, any>,
  isCloud: () => boolean = isCloudEdition,
): WsHandler<any, any> {
  return async (ctx, data) => {
    if (isCloud()) {
      throw new HandlerError(NOT_AVAILABLE_IN_EDITION, `'${action}' is not available on Teros cloud.`)
    }
    return handler(ctx, data)
  }
}

export function withCloudOnlyGate<R extends Pick<WsRouter, "register">>(
  router: R,
  isCloud: () => boolean = isCloudEdition,
): R {
  return new Proxy(router, {
    get(target, prop, receiver) {
      if (prop === "register") {
        return (action: string, handler: WsHandler<any, any>) =>
          target.register(
            action,
            CLOUD_ONLY_ACTIONS.has(action) ? cloudOnlyHandler(action, handler, isCloud) : handler,
          )
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}
