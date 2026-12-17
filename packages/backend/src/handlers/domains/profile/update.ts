/**
 * profile.update — Update current user profile
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import type { WsHandlerContext } from '@teros/shared'
import type { UserService } from '../../../auth/user-service'
import { INTERFACE_MODES, type InterfaceMode } from '../../../auth/types'

interface UpdateProfileData {
  displayName?: string
  avatarUrl?: string
  description?: string
  locale?: string
  timezone?: string
  /** CSUM-REQ-2 */
  conversationSummary?: boolean
  /** FOCUS-REQ-2 */
  interfaceMode?: InterfaceMode
}

interface ProfileData {
  userId: string
  displayName: string
  email: string
  avatarUrl?: string
  description?: string
  locale?: string
  timezone?: string
  conversationSummary: boolean
  interfaceMode: InterfaceMode
  createdAt: string
}

/** @spec CSUM-REQ-2 @spec FOCUS-REQ-2 */
export function createUpdateProfileHandler(userService: UserService) {
  return async function updateProfile(
    ctx: WsHandlerContext,
    rawData: unknown,
  ): Promise<ProfileData> {
    const data = rawData as UpdateProfileData

    if (Object.keys(data).length === 0) {
      throw new HandlerError('INVALID_UPDATE', 'No fields to update')
    }
    if (data.conversationSummary !== undefined && typeof data.conversationSummary !== 'boolean') {
      throw new HandlerError('INVALID_UPDATE', 'conversationSummary must be a boolean')
    }
    if (data.interfaceMode !== undefined && !INTERFACE_MODES.includes(data.interfaceMode)) {
      throw new HandlerError('INVALID_UPDATE', `interfaceMode must be one of: ${INTERFACE_MODES.join(', ')}`)
    }

    const updated = await userService.updateProfile(ctx.userId, {
      displayName: data.displayName,
      avatarUrl: data.avatarUrl,
      description: data.description,
      locale: data.locale,
      timezone: data.timezone,
      conversationSummary: data.conversationSummary,
      interfaceMode: data.interfaceMode,
    })

    if (!updated) {
      throw new HandlerError('USER_NOT_FOUND', 'User not found')
    }

    return {
      userId: updated.userId,
      displayName: updated.profile.displayName,
      email: updated.profile.email,
      avatarUrl: updated.profile.avatarUrl,
      description: updated.profile.description,
      locale: updated.profile.locale,
      timezone: updated.profile.timezone,
      conversationSummary: updated.profile.conversationSummary,
      interfaceMode: updated.profile.interfaceMode,
      createdAt: updated.createdAt.toISOString(),
    }
  }
}
