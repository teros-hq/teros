/**
 * MCA SDK workspace scope (MCAWS). The process may start without a workspace
 * id. The call that would have guessed one throws, and names MCA_WORKSPACE_ID.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { buildResourceMethods } from '../../../mca-sdk/src/http-server'
import { buildContextMethods } from '../../../mca-sdk/src/stdio-server'
import { McaWebSocketClient } from '../../../mca-sdk/src/websocket-client'
import { requireNonEmptyId } from '../../../mca-sdk/src/workspace-scope'

const ENV_KEYS = ['MCA_WORKSPACE_ID', 'MCA_USER_ID', 'MCA_APP_ID', 'MCA_REQUEST_ID'] as const
const backup: Record<string, string | undefined> = {}

function saveEnv(): void {
  for (const key of ENV_KEYS) backup[key] = process.env[key]
}

function restoreEnv(): void {
  for (const key of ENV_KEYS) {
    if (backup[key] === undefined) delete process.env[key]
    else process.env[key] = backup[key]
  }
}

afterEach(() => {
  restoreEnv()
})

describe('stdio resource scope', () => {
  it('[MCAWS-AC-1] volume, share, storage and a temp path fail closed', async () => {
    saveEnv()
    process.env.MCA_USER_ID = 'user_should_not_be_the_scope'
    delete process.env.MCA_WORKSPACE_ID
    delete process.env.MCA_REQUEST_ID

    const resources = buildContextMethods(null)
    const volumeError = await resources.volume.list('/').catch((error: Error) => error)
    expect(volumeError).toBeInstanceOf(Error)
    expect((volumeError as Error).message).toMatch(/MCA_WORKSPACE_ID/)
    expect((volumeError as Error).message).not.toMatch(/user_should_not_be_the_scope/)
    await expect(resources.share.share('/workspace/a.txt')).rejects.toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.storage.get('docs', '1')).toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.volume.getTempPath('note.txt')).toThrow(/MCA_REQUEST_ID/)
  })

  it('[MCAWS-AC-1] a set MCA_WORKSPACE_ID is the scope, and a missing callback is a different error', async () => {
    saveEnv()
    process.env.MCA_WORKSPACE_ID = 'work_real'
    const resources = buildContextMethods(null)
    await expect(resources.volume.stat('/')).rejects.toThrow(/callbackUrl/)
  })
})

describe('http resource scope', () => {
  it('[MCAWS-AC-1] an HTTP call with a user id and no workspaceId throws MCA_WORKSPACE_ID', async () => {
    const resources = buildResourceMethods(
      null,
      { userId: 'user_should_not_be_the_scope' },
      'Cannot access resources',
    )
    await expect(resources.volume.read('/a')).rejects.toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.getData('k')).toThrow(/MCA_WORKSPACE_ID/)
    await expect(resources.share.share('/a')).rejects.toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.storage.put('c', 'd', {})).toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.getScope()).toThrow(/MCA_WORKSPACE_ID/)
    expect(() => resources.volume.getTempPath('x')).toThrow(/MCA_REQUEST_ID/)
    try {
      resources.getScope()
      throw new Error('getScope should have thrown')
    } catch (error) {
      expect((error as Error).message).not.toMatch(/user_should_not_be_the_scope/)
    }
  })

  it('[MCAWS-AC-1] the call request id is the session, not the user id', () => {
    const resources = buildResourceMethods(
      null,
      { userId: 'user_1', workspaceId: 'work_1', requestId: 'req_9' },
      'Cannot access resources',
    )
    expect(resources.volume.getTempPath('x')).toBe('/tmp/req_9/x')
    expect(resources.getScope()).toBe('work_1')
  })
})

describe('identity ids', () => {
  it('[MCAWS-AC-1] missing user and app ids name the variable', () => {
    expect(() => requireNonEmptyId('MCA_USER_ID', undefined)).toThrow(/MCA_USER_ID is required/)
    expect(() => requireNonEmptyId('MCA_APP_ID', '   ')).toThrow(/MCA_APP_ID is required/)
  })

  it('[MCAWS-AC-1] a WebSocket URL without appId throws and does not use unknown', () => {
    expect(() => new McaWebSocketClient({ url: 'ws://backend.test/mca' })).toThrow(/appId is required/)
  })
})
