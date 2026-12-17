/**
 * Shared invitation-email builder. @spec MUW-REQ-15 @spec MUW-REQ-17
 *
 * Extracted from add-member.ts / resend-invitation.ts, which each carried a
 * private copy of this logic — and both were broken the same way: they called
 * bare `require('../../../config')`, which is undefined under tsx + ESM
 * ("type": "module"), so the invitation email silently failed on both paths
 * (the catch swallowed the ReferenceError → invitationEmailSent: false).
 * This module uses a static ESM import instead.
 *
 * Used by:
 *   - WS handler workspace.add_member      (handlers/domains/workspace/add-member.ts)
 *   - WS handler workspace.resend_invitation (handlers/domains/workspace/resend-invitation.ts)
 *   - MCA HTTP path POST /resources/workspaces/:id/members (routes/mca-resources-handlers.ts)
 */

import { configuredEmailOrigin, invitationUrl } from '../../../lib/email-links'
import { config } from '../../../config'
import { isEmailConfigured, getEmailService } from '../../../services/email-service'
import type { Db } from 'mongodb'
import type { UserService } from '../../../auth/user-service'

export type InvitationEmailSendFn = (
  to: string,
  vars: Record<string, string>,
) => Promise<boolean>

/**
 * Build the best-effort invitation email sender (non-blocking, never
 * throws — returns false on failure so the membership is still created).
 *
 * `inviterUserId` is resolved to a display name for the subject line and the
 * INVITER_NAME template variable (WorkspaceService passes the raw userId in
 * vars.INVITER_NAME; this overrides it with the display name).
 */
export function buildInvitationEmailSendFn(
  userService: UserService,
  db: Db,
  inviterUserId: string,
  opts: { logTag: string },
): InvitationEmailSendFn {
  return async function sendInvitationEmail(
    to: string,
    vars: Record<string, string>,
  ): Promise<boolean> {
    if (!isEmailConfigured()) {
      console.warn(`[${opts.logTag}] Email not configured — invitation email skipped`)
      return false
    }

    try {
      // Resolve inviter display name
      const inviter = await userService.getByUserId(inviterUserId)
      const inviterName = inviter?.profile?.displayName ?? inviterUserId

      const origin = configuredEmailOrigin()
      if (!origin || !vars.INVITE_TOKEN) {
        console.warn(`[${opts.logTag}] Missing invitation token or invalid APP_URL — email skipped`)
        return false
      }
      const ctaUrl = invitationUrl(origin, to, vars.INVITE_TOKEN)

      const emailService = getEmailService(db)
      const result = await emailService.send({
        to,
        subject: `${inviterName} invited you to join Teros`,
        template: 'workspace-invitation',
        secretVariables: ['INVITE_TOKEN', 'CTA_URL'],
        variables: {
          ...vars,
          INVITER_NAME: inviterName,
          CTA_URL: ctaUrl,
          STATIC_BASE_URL: config.static.baseUrl,
        },
      })
      return result.success
    } catch (e) {
      console.error(`[${opts.logTag}] Failed to send invitation email:`, e)
      return false
    }
  }
}
