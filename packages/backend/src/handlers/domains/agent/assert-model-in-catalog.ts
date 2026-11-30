/**
 * assertModelInCatalog — a model that is not in the catalog is a configuration
 * error, never a case to cover with a guess (Pablo, 2026-11-19).
 *
 * Every write of a model id onto an agent (`selectedModelId`) or a core
 * (`modelId`) goes through here, so a typo fails at the write — with a message
 * that names the cause — instead of blowing up in a conversation much later.
 *
 * Semantics: "exists in the catalog". `ModelService.validateModel()` also
 * demands `status: 'active'`; that is the wrong bar for a write path, because a
 * `deprecated` model is still served and may be legitimately in use (the
 * 2026-11 remap migrations exist precisely because such models linger).
 * Rejecting it would make every unrelated save of an agent/core pinned to one
 * fail. Only absence is an error. Writes that leave the stored value unchanged
 * skip the check (`current`), so saving other fields never depends on the
 * catalog.
 */

import type { Db } from 'mongodb'
import { isCloudEdition } from '@teros/shared'
import { HandlerError } from '../../../ws-framework/WsRouter'
import { COLLECTIONS, collection } from '../../../db'
import { providerOwnerFilter } from '../../../services/instance-providers'

export type CatalogLookup = (modelId: string) => Promise<unknown | null>

export function modelNotInCatalogMessage(modelId: string): string {
  return (
    `Model '${modelId}' does not exist in the model catalog. ` +
    `Declare it in the catalog first (models collection) or pick an existing modelId.`
  )
}

export async function assertModelInCatalog(
  lookup: CatalogLookup,
  modelId: unknown,
  current?: unknown,
): Promise<void> {
  if (modelId === null || modelId === undefined) return
  if (typeof modelId !== 'string' || !modelId.trim()) {
    throw new HandlerError('INVALID_MODEL_ID', 'modelId must be a non-empty string')
  }
  if (current === modelId) return
  if (!(await lookup(modelId))) {
    throw new HandlerError('MODEL_NOT_IN_CATALOG', modelNotInCatalogMessage(modelId))
  }
}

/** Catalog lookup bound to a Db (the `models` collection). */
export function catalogLookup(db: Db): CatalogLookup {
  return (modelId) => collection(db, COLLECTIONS.models).findOne({ modelId })
}

export function catalogOrProviderLookup(db: Db, providerId: unknown, userId: string): CatalogLookup {
  const catalog = catalogLookup(db)
  if (isCloudEdition()) return catalog
  return async (modelId) => {
    const known = await catalog(modelId)
    if (known) return known
    if (typeof providerId !== 'string' || !providerId) return null
    const provider = await collection(db, COLLECTIONS.userProviders).findOne({ providerId, ...(await providerOwnerFilter(db, userId)) })
    if (provider?.providerType !== 'openai-compatible') return null
    const models = Array.isArray(provider?.models) ? (provider!.models as Array<{ modelId?: string; gone?: boolean }>) : []
    return models.find((m) => m?.modelId === modelId && !m.gone) ?? null
  }
}
