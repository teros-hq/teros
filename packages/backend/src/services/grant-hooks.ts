import type { Db } from 'mongodb'
import type { AppGrantHook } from '@teros/shared'
import type { AgentInstance } from '../types/database'
import { AgentMailboxService } from './agent-mailbox-service'

/**
 * Run the manifest `onGrant` hook. The grant itself is already stored.
 * A hook failure is logged and does not undo the grant.
 *
 * @spec APPFLG-REQ-2
 */
export async function runGrantHook(
  db: Db,
  hook: AppGrantHook,
  agent: AgentInstance,
  opts: { preferredName?: string; logPrefix: string; agentId: string },
): Promise<void> {
  if (hook !== 'mailbox') return
  try {
    const mailboxService = new AgentMailboxService(db)
    const result = await mailboxService.ensureMailbox(agent, { preferredName: opts.preferredName })
    console.log(
      `${opts.logPrefix} ${opts.agentId} → ${result.address} (${result.status}${result.reason ? `, ${result.reason}` : ''})`,
    )
  } catch (error) {
    console.error(`${opts.logPrefix} FAILED for ${opts.agentId} (grant NOT affected):`, error)
  }
}
