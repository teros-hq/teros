/**
 * provider.list — List all providers for the current user
 */

import type { WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import { canManageProviders, findDefaultProvider, instanceEdition } from "../../../services/instance-providers"
import { isProviderTypeAvailable } from "../../../services/provider-availability"
import type { ProviderService } from "../../../services/provider-service"

export function createListProvidersHandler(providerService: ProviderService, db?: Db) {
  return async function listProviders(ctx: WsHandlerContext) {
    if (db && !instanceEdition.isCloud()) await findDefaultProvider(db, ctx.userId)
    const providers = await providerService.listUserProviders(ctx.userId)
    const manages = db ? await canManageProviders(db, ctx.userId) : true

    // Strip encrypted data before sending to client.
    // Edition gate (TER-EDITION): local-Ollama records are not listed in cloud
    // (they are unusable there — the runtime resolver refuses them), so they
    // must not surface in the provider windows either. Self-hosted: unchanged.
    const sanitized = providers
      .filter((p) => isProviderTypeAvailable(p.providerType))
      .map((p) => ({
      providerId: p.providerId,
      providerType: p.providerType,
      displayName: p.displayName,
      config: manages ? p.config : {},
      models: p.models,
      ...(p.otherModels ? { otherModels: p.otherModels } : {}),
      defaultModelId: p.defaultModelId,
      isDefault: p.isDefault ?? false,
      priority: p.priority,
      status: p.status,
      lastTestedAt: p.lastTestedAt,
      errorMessage: p.errorMessage,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }))

    return { providers: sanitized }
  }
}
