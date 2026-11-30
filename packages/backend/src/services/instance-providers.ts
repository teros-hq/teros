import { isCloudEdition } from '@teros/shared'
import type { Db } from 'mongodb'
import { getSystemRole } from '../auth/auth-helpers'
import { COLLECTIONS } from '../db/collections'
import { collection } from '../db/helpers'
import { HandlerError } from '../ws-framework/WsRouter'

export const instanceEdition = { isCloud: isCloudEdition }

export const PROVIDERS_ADMIN_ONLY =
  'Only an admin of this Teros can connect or change models. Everyone here chats with the models an admin connected.'

export const NO_INSTANCE_MODEL =
  'No model is connected to this Teros yet. Ask the person who runs this Teros to connect one; your agents answer as soon as they do.'

export const NO_MODEL_FOR_ADMIN =
  'No model is connected to this Teros. Open Providers to connect one, or to set one as the default; your agents answer as soon as you do.'

async function instanceAdminIds(db: Db): Promise<string[]> {
  const admins = await collection<{ userId: string }>(db, COLLECTIONS.users)
    .find({ role: { $in: ['admin', 'super'] } })
    .sort({ createdAt: 1, userId: 1 })
    .toArray()
  return admins.map((a) => a.userId)
}

export async function providerOwnerFilter(db: Db, userId: string): Promise<{ userId: string | { $in: string[] } }> {
  if (instanceEdition.isCloud()) return { userId }
  const admins = await instanceAdminIds(db)
  return { userId: { $in: admins.length > 0 ? admins : [userId] } }
}

export async function canManageProviders(db: Db, userId: string): Promise<boolean> {
  if (instanceEdition.isCloud()) return true
  if ((await getSystemRole(db, userId)) !== null) return true
  return (await instanceAdminIds(db)).length === 0
}

export async function assertCanManageProviders(db: Db, userId: string): Promise<void> {
  if (!(await canManageProviders(db, userId))) throw new HandlerError('FORBIDDEN', PROVIDERS_ADMIN_ONLY)
}

export async function findDefaultProvider<T>(db: Db, userId: string, extra: Record<string, unknown> = {}): Promise<T | null> {
  const coll = collection<any>(db, COLLECTIONS.userProviders)
  if (instanceEdition.isCloud()) return coll.findOne({ userId, isDefault: true, status: 'active', ...extra })
  const owners = await providerOwnerFilter(db, userId)
  const active = await coll.find({ ...owners, status: 'active', ...extra }).sort({ createdAt: 1, providerId: 1 }).toArray()
  const flagged = active.filter((p) => p.isDefault === true)
  const chosen = flagged.find(providerAnswered) ?? active.find(providerAnswered)
  if (!chosen) return flagged[0] ?? null
  if (chosen.isDefault !== true) {
    const now = new Date().toISOString()
    await coll.updateMany({ ...owners, providerId: { $ne: chosen.providerId }, isDefault: true }, { $set: { isDefault: false, updatedAt: now } })
    await coll.updateOne({ providerId: chosen.providerId }, { $set: { isDefault: true, updatedAt: now } })
  }
  return chosen
}

export function providerAnswered(p: { models?: unknown[]; lastTestedAt?: string }): boolean {
  return (p.models?.length ?? 0) > 0 && !!p.lastTestedAt
}

export async function claimInstanceDefaultIfNone(db: Db, userId: string, providerId: string): Promise<boolean> {
  if (instanceEdition.isCloud() || (await findDefaultProvider(db, userId))) return false
  const coll = collection<any>(db, COLLECTIONS.userProviders)
  const now = new Date().toISOString()
  await coll.updateMany(
    { ...(await providerOwnerFilter(db, userId)), providerId: { $ne: providerId }, isDefault: true },
    { $set: { isDefault: false, updatedAt: now } },
  )
  await coll.updateOne({ providerId }, { $set: { isDefault: true, updatedAt: now } })
  return true
}

export async function handOverInstanceProviders(db: Db, fromUserId: string): Promise<number> {
  if (instanceEdition.isCloud()) return 0
  const admins = await instanceAdminIds(db)
  const to = admins.find((id) => id !== fromUserId)
  if (!to || !admins.includes(fromUserId)) return 0
  const coll = collection<any>(db, COLLECTIONS.userProviders)
  const owned = await coll.find({ userId: fromUserId }).toArray()
  if (owned.length === 0) return 0
  const { ProviderService } = await import('./provider-service')
  const providers = new ProviderService(db)
  const instanceDefault = await findDefaultProvider<{ providerId: string }>(db, fromUserId)
  let moved = 0
  for (const p of owned) {
    const secrets = p.encryptedData ? await providers.getProviderSecrets(fromUserId, p.providerId) : null
    if (p.encryptedData && !secrets) continue
    const isDefault = p.providerId === instanceDefault?.providerId
    if (isDefault) await coll.updateMany({ userId: to }, { $set: { isDefault: false } })
    await coll.updateOne({ providerId: p.providerId }, { $set: { userId: to, isDefault, updatedAt: new Date().toISOString() } })
    if (secrets) await providers.setProviderSecrets(to, p.providerId, secrets)
    moved++
  }
  console.log(`[instance-providers] ${moved} provider(s) of ${fromUserId} now belong to admin ${to}`)
  return moved
}
