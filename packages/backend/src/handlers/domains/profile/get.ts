/**
 * profile.get — Get current user profile
 */

import { HandlerError } from '../../../ws-framework/WsRouter'
import { type InterfaceMode, toIsoString } from '../../../auth/types'
import type { WsHandlerContext } from '@teros/shared'
import type { UserService } from '../../../auth/user-service'
import { type SetupCapabilities, TEROS_EDITION, type TerosEdition } from '@teros/shared'

interface ProfileData {
  userId: string
  displayName: string
  email: string
  avatarUrl?: string
  description?: string
  locale?: string
  timezone?: string
  /** Show the agent's summary on a new conversation (CSUM-REQ-2). */
  conversationSummary: boolean
  /** The frame the app shows (FOCUS-REQ-2). */
  interfaceMode: InterfaceMode
  createdAt: string
  termsAcceptedAt?: string
  onboardingCompletedAt?: string
  accessGranted: boolean
  /** Deployment edition, decided by the backend at runtime (ONB-REQ-1). */
  edition: TerosEdition
  capabilities?: SetupCapabilities
  badges?: Array<'founding_partner' | 'early_bird'>
  lastChangelogSeen?: string
  /** Opt-in for anonymized conversation evaluation (default false) */
  consent?: {
    evaluationOptIn: boolean
    evaluationConsentAt?: string
    evaluationConsentVersion?: string
  }
}

export function createGetProfileHandler(
  userService: UserService,
  capabilities?: (userId: string) => Promise<SetupCapabilities> | SetupCapabilities | undefined,
) {
  return async function getProfile(ctx: WsHandlerContext): Promise<ProfileData> {
    const user = await userService.getByUserId(ctx.userId)

    if (!user) {
      throw new HandlerError('USER_NOT_FOUND', 'User not found')
    }

    const caps = capabilities ? await Promise.resolve(capabilities(ctx.userId)).catch(() => undefined) : undefined

    return {
      userId: user.userId,
      displayName: user.profile.displayName,
      email: user.profile.email,
      avatarUrl: user.profile.avatarUrl,
      description: user.profile.description,
      locale: user.profile.locale,
      timezone: user.profile.timezone,
      conversationSummary: user.profile.conversationSummary,
      interfaceMode: user.profile.interfaceMode,
      createdAt: user.createdAt.toISOString(),
      termsAcceptedAt: toIsoString(user.termsAcceptedAt),
      onboardingCompletedAt: toIsoString(user.onboardingCompletedAt),
      accessGranted: user.accessGranted ?? false,
      edition: TEROS_EDITION,
      ...(caps ? { capabilities: caps } : {}),
      badges: user.badges ?? [],
      lastChangelogSeen: user.lastChangelogSeen,
      consent: {
        evaluationOptIn: user.consent?.evaluationOptIn ?? false,
        evaluationConsentAt: toIsoString(user.consent?.evaluationConsentAt),
        evaluationConsentVersion: user.consent?.evaluationConsentVersion,
      },
    }
  }
}
