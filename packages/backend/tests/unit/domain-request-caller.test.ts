import { expect, it } from 'bun:test';
import type { Db } from 'mongodb';
import { McaConnectionManager } from '../../src/services/mca-connection-manager';
import { WsRouter } from '../../src/ws-framework/WsRouter';
import { InMemoryDb } from './_in-memory-db';

const WS = 'work_1';

it('a domain_request runs as the member who calls, and is refused for anybody else', async () => {
  const db = new InMemoryDb();
  db.seed('workspaces', [{ workspaceId: WS, ownerId: 'user_owner', status: 'active' }]);
  db.seed('workspace_members', [
    { workspaceId: WS, userId: 'user_member', role: 'write', status: 'active' },
    { workspaceId: WS, userId: 'user_reader', role: 'read', status: 'active' },
    { workspaceId: WS, userId: 'user_pending', role: 'write', status: 'pending' },
  ]);
  db.seed('mca_catalog', [{ mcaId: 'mca.x', backendActions: ['test.whoami'] }]);
  const router = new WsRouter();
  router.register('test.whoami', async (ctx) => ({ userId: ctx.userId }));
  const connections = new McaConnectionManager(db as unknown as Db, { wsRouter: router } as never) as any;
  const ask = async (userId?: string) => {
    let answer: any;
    connections.send = (_appId: string, message: unknown) => void (answer = message);
    await connections.handleDomainRequest('app_x', { ws: {}, appId: 'app_x', mcaId: 'mca.x', ownerId: WS }, 'r', 'test.whoami', {}, { userId });
    return answer.code ?? answer.data.userId;
  };
  for (const userId of ['user_owner', 'user_member', 'user_reader']) expect(await ask(userId)).toBe(userId);
  for (const userId of ['user_pending', 'user_removed', undefined]) expect(await ask(userId)).toBe('FORBIDDEN');
});
