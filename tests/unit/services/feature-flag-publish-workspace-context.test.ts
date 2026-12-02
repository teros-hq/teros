/**
 * FeatureFlagService.publishChanges — re-resolves with workspace context (TER-460).
 *
 * The `featureFlags.changed` push re-resolved the flags with a bare `{ userId }`:
 * a workspace-level override came out INVISIBLE in the push — the client received
 * the stale default just when an admin enabled the flag for their workspace. The
 * fix resolves the user's first workspace (same criterion as the
 * `featureFlags.get` handler) and includes `workspaceId` in the resolution context.
 *
 * These tests BITE the fix: they spy on `resolveWithSource` and assert the EXACT
 * context each flag is re-resolved with. Without the fix, the context arrives with no
 * `workspaceId` and the `toEqual` turns red.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { FeatureFlagService } from '../../../packages/backend/src/services/feature-flag-service';

/** minimal db mock: the constructor only assigns collections; the queries return empty. */
function fakeDb(): any {
  const col = {
    find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }),
    findOne: async () => null,
    createIndex: async () => {},
    updateOne: async () => ({}),
  };
  return { collection: () => col };
}

function sessionFor(userId: string): any {
  return { userId, ws: { readyState: 1, send: () => {} } };
}

describe('publishChanges re-resuelve con workspace context (TER-460)', () => {
  it('incluye el workspaceId del primer workspace del usuario en el context de resolución', async () => {
    const svc = new FeatureFlagService(fakeDb());
    svc.setSessionManager({ getAllActiveSessions: () => [sessionFor('u1')] } as any);
    svc.setWorkspaceService({
      listUserWorkspaces: async (userId: string) => {
        expect(userId).toBe('u1');
        return [{ workspaceId: 'ws1' }, { workspaceId: 'ws2' }];
      },
    } as any);

    const resolveSpy = spyOn(svc as any, 'resolveWithSource').mockResolvedValue({
      value: true,
      source: 'workspace',
      type: 'boolean',
    });

    await svc.publishChanges(['voice.enabled']);

    expect(resolveSpy).toHaveBeenCalledTimes(1);
    const [key, context] = resolveSpy.mock.calls[0];
    expect(key).toBe('voice.enabled');
    // EXACT payload: without the fix the context is { userId: 'u1' } and this toEqual
    // fails (expected workspaceId 'ws1' vs missing). Takes the FIRST workspace.
    expect(context).toEqual({ userId: 'u1', workspaceId: 'ws1' });
  });

  it('resuelve un context por sesión activa, cada una con su propio workspace', async () => {
    const svc = new FeatureFlagService(fakeDb());
    svc.setSessionManager({
      getAllActiveSessions: () => [sessionFor('u1'), sessionFor('u2')],
    } as any);
    svc.setWorkspaceService({
      listUserWorkspaces: async (userId: string) =>
        userId === 'u1' ? [{ workspaceId: 'wsA' }] : [{ workspaceId: 'wsB' }],
    } as any);

    const resolveSpy = spyOn(svc as any, 'resolveWithSource').mockResolvedValue({
      value: true,
      source: 'workspace',
      type: 'boolean',
    });

    await svc.publishChanges(['voice.enabled']);

    const contexts = resolveSpy.mock.calls.map((c) => c[1]);
    // Without the fix, both contexts would be { userId } with no workspaceId → red.
    expect(contexts).toEqual([
      { userId: 'u1', workspaceId: 'wsA' },
      { userId: 'u2', workspaceId: 'wsB' },
    ]);
  });
});
