/**
 * provider.update — Update provider settings (displayName, priority, status, defaultModelId, isDefault)
 */

import { isCloudEdition, type WsHandlerContext } from "@teros/shared"
import type { Db } from "mongodb"
import type { ModelSetting, ProviderService, UserProviderRecord } from "../../../services/provider-service"
import { providerOwnerFilter } from "../../../services/instance-providers"
import { HandlerError } from "../../../ws-framework/WsRouter"

interface UpdateProviderData {
  providerId: string
  displayName?: string
  priority?: number
  status?: "active" | "disabled"
  /** Set to null to clear the default model */
  defaultModelId?: string | null
  /**
   * If true, marks this provider as the user's default.
   * Automatically clears isDefault from all other providers of this user.
   */
  isDefault?: boolean
  modelSetting?: {
    model: string
    temperature?: number | null
    contextWindow?: number | null
    maxOutputTokens?: number | null
  }
}

function settingValue(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new HandlerError("INVALID_INPUT", `${field} must be a number between ${min} and ${max}`)
  }
  return value
}

function mergeModelSetting(config: Record<string, any> | undefined, input: NonNullable<UpdateProviderData["modelSetting"]>) {
  const model = typeof input.model === "string" ? input.model.trim() : ""
  if (!model) throw new HandlerError("INVALID_INPUT", "modelSetting.model is required")
  const next: ModelSetting = { model }
  const temperature = settingValue(input.temperature, "temperature", 0, 2)
  const contextWindow = settingValue(input.contextWindow, "contextWindow", 1024, 100_000_000)
  const maxOutputTokens = settingValue(input.maxOutputTokens, "maxOutputTokens", 16, 100_000_000)
  if (temperature !== undefined) next.temperature = temperature
  if (contextWindow !== undefined) next.contextWindow = Math.floor(contextWindow)
  if (maxOutputTokens !== undefined) next.maxOutputTokens = Math.floor(maxOutputTokens)
  const others = (Array.isArray(config?.modelSettings) ? (config!.modelSettings as ModelSetting[]) : []).filter(
    (s) => s?.model !== model,
  )
  return Object.keys(next).length > 1 ? [...others, next] : others
}

export function createUpdateProviderHandler(db: Db, providerService: ProviderService) {
  return async function updateProvider(ctx: WsHandlerContext, rawData: unknown) {
    const data = rawData as UpdateProviderData
    const { providerId, displayName, priority, status, defaultModelId, isDefault, modelSetting } = data

    if (!providerId) {
      throw new HandlerError("MISSING_PROVIDER_ID", "providerId is required")
    }

    // Verify ownership
    const providers = await providerService.listUserProviders(ctx.userId)
    const owned = providers.find((p) => p.providerId === providerId)
    if (!owned) {
      throw new HandlerError("PROVIDER_NOT_FOUND", "Provider not found or not owned by user")
    }

    // If setting as default, first clear isDefault from all other providers of this user
    if (isDefault === true) {
      await db.collection("user_providers").updateMany(
        { ...(await providerOwnerFilter(db, ctx.userId)), providerId: { $ne: providerId } },
        { $set: { isDefault: false, updatedAt: new Date().toISOString() } },
      )
    }

    const updates: Partial<UserProviderRecord> = { updatedAt: new Date().toISOString() }
    if (displayName !== undefined) updates.displayName = displayName
    if (priority !== undefined) updates.priority = priority
    if (status !== undefined) updates.status = status
    if (isDefault !== undefined) updates.isDefault = isDefault
    if (modelSetting !== undefined && !isCloudEdition()) {
      if (owned.providerType !== "openai-compatible") {
        throw new HandlerError("INVALID_INPUT", "Model settings are only kept for openai-compatible providers")
      }
      updates.config = { ...(owned.config ?? {}), modelSettings: mergeModelSetting(owned.config, modelSetting) }
    }

    // defaultModelId: null means "clear it", string means "set it"
    const mongoSet: Record<string, any> = { ...updates }
    const mongoUnset: Record<string, any> = {}
    if (defaultModelId === null) {
      mongoUnset.defaultModelId = ''
    } else if (defaultModelId !== undefined) {
      mongoSet.defaultModelId = defaultModelId
    }

    await db.collection("user_providers").updateOne(
      { providerId },
      {
        $set: mongoSet,
        ...(Object.keys(mongoUnset).length > 0 ? { $unset: mongoUnset } : {}),
      },
    )

    console.log(
      `[provider.update] Updated provider ${providerId} for user ${ctx.userId}` +
        (isDefault === true ? " (set as default)" : ""),
    )

    return { providerId, ...updates }
  }
}
