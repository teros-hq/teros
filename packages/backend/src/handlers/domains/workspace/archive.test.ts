import { describe, expect, test } from 'bun:test'
import { isCloudEdition } from '@teros/shared'
import { createArchiveWorkspaceHandler } from './archive'

const service = (type: 'private' | 'shared') => {
  const calls: string[] = []
  return {
    calls,
    svc: {
      getWorkspace: async () => ({ workspaceId: 'w1', ownerId: 'u1', type }),
      getWorkspaceMembers: async () => [],
      archiveWorkspace: async (id: string) => {
        calls.push(id)
        return true
      },
    } as never,
  }
}

describe('workspace.archive', () => {
  test('a Private workspace is refused on self-hosted and left alone', async () => {
    const { svc, calls } = service('private')
    const handler = createArchiveWorkspaceHandler(svc, null)
    if (isCloudEdition()) return
    await expect(handler({ userId: 'u1' } as never, { workspaceId: 'w1' })).rejects.toThrow('cannot be archived')
    expect(calls).toEqual([])
  })

  test('a shared workspace is archived', async () => {
    const { svc, calls } = service('shared')
    const handler = createArchiveWorkspaceHandler(svc, null)
    await handler({ userId: 'u1' } as never, { workspaceId: 'w1' })
    expect(calls).toEqual(['w1'])
  })
})
