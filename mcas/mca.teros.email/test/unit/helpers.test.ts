/**
 * Secret reads fail out loud. The mailbox provision-once retry stays.
 */

import { describe, expect, it } from 'bun:test'
import { withMailContext, withSystemSecrets } from '../../src/tools/helpers.js'

function ctx(opts: {
  system?: () => Promise<Record<string, string>>
  user?: () => Promise<Record<string, string>>
  provision?: () => Promise<unknown>
}) {
  const calls = { provision: 0, user: 0 }
  return {
    calls,
    context: {
      execution: { agentId: 'agent_1' },
      getSystemSecrets: opts.system ?? (async () => ({ STALWART_BASE_URL: 'https://mail.example' })),
      getUserSecrets: async () => {
        calls.user += 1
        return opts.user ? opts.user() : { MAIL_ACCOUNT: 'ada@agents.teros.ai' }
      },
      backend: {
        provisionMailbox: async () => {
          calls.provision += 1
          return opts.provision ? opts.provision() : {}
        },
      },
    } as any,
  }
}

describe('email secret reads', () => {
  it('[MBX-AC-1] a failed system secret read names the cause and does not return empty', async () => {
    const { context } = ctx({
      system: async () => {
        throw new Error('callback 500')
      },
    })
    await expect(withSystemSecrets(context)).rejects.toThrow('could not read email secrets: callback 500')
  })

  it('[MBX-AC-1] a failed user secret read is not treated as no mailbox', async () => {
    const { context, calls } = ctx({
      user: async () => {
        throw new Error('store down')
      },
    })
    await expect(withMailContext(context)).rejects.toThrow('could not read email secrets: store down')
    expect(calls.provision).toBe(0)
  })

  it('[MBX-AC-1] a missing mailbox is provisioned once, then the secret read is retried', async () => {
    let reads = 0
    const { context, calls } = ctx({
      user: async () => {
        reads += 1
        if (reads === 1) return {}
        return { MAIL_ACCOUNT: 'ada@agents.teros.ai' }
      },
    })
    await expect(withMailContext(context)).rejects.toThrow(/AUTH_REQUIRED|STALWART|credential/i)
    expect(calls.provision).toBe(1)
    expect(reads).toBe(2)
  })
})
