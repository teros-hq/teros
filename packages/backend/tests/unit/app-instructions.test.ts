/**
 * App instructions — saving them: app.rename with `context`
 * (docs/specs/apps/app-instructions.md).
 */

import { describe, expect, it } from 'bun:test'
import { createRenameAppHandler } from '../../src/handlers/domains/app/rename'

function setup() {
  const renames: unknown[][] = []
  const contexts: unknown[][] = []
  const service = {
    renameApp: async (...args: unknown[]) => {
      renames.push(args)
      return { success: true }
    },
    updateAppContext: async (...args: unknown[]) => {
      contexts.push(args)
      return { success: true }
    },
  }
  const handler = createRenameAppHandler(service as never)
  const call = (data: unknown) => handler({ userId: 'user_1' } as never, data)
  return { call, renames, contexts }
}

describe('app.rename with instructions', () => {
  it('[AINS-AC-1] instructions alone are saved and the name is not touched', async () => {
    const { call, renames, contexts } = setup()
    const result = await call({ appId: 'app_1', context: 'Only read.' })
    expect(result).toEqual({ appId: 'app_1', context: 'Only read.' })
    expect(contexts).toEqual([['app_1', 'user_1', 'Only read.']])
    expect(renames).toEqual([])
  })

  it('[AINS-AC-2] a name alone renames, and both together do both', async () => {
    const { call, renames, contexts } = setup()
    expect(await call({ appId: 'app_1', name: 'designs' })).toEqual({ appId: 'app_1', name: 'designs' })
    expect(contexts).toEqual([])
    await call({ appId: 'app_1', name: 'penpot', context: 'x' })
    expect(renames).toEqual([
      ['app_1', 'user_1', 'designs'],
      ['app_1', 'user_1', 'penpot'],
    ])
    expect(contexts).toEqual([['app_1', 'user_1', 'x']])
  })

  it('[AINS-AC-3] an empty name, or neither name nor instructions, is refused and changes nothing', async () => {
    const { call, renames, contexts } = setup()
    await expect(call({ appId: 'app_1', name: '', context: 'x' })).rejects.toMatchObject({ code: 'MISSING_NAME' })
    await expect(call({ appId: 'app_1' })).rejects.toMatchObject({ code: 'MISSING_NAME' })
    expect(renames).toEqual([])
    expect(contexts).toEqual([])
  })
})
