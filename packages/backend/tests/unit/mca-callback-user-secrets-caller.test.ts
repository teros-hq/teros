import { describe, expect, test } from 'bun:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createMcaCallbackRoutes } from '../../src/routes/mca-callback-routes';
import { issueMcaCallGrant, resolveMcaCallGrant } from '../../src/services/mca-call-grants';
import { executeToolViaHttp } from '../../src/services/mca-manager.tools';

type Row = Record<string, unknown>;

function fakeDb(apps: Row[], workspaces: Row[]) {
  const store: Record<string, Row[]> = { apps, workspaces };
  return {
    collection(name: string) {
      const rows = store[name] ?? [];
      return {
        findOne: async (q: Row) => rows.find((row) => Object.entries(q).every(([k, v]) => row[k] === v)) ?? null,
      };
    },
  } as any;
}

function fakeContainerManager(tokens: Record<string, string>, mcaIds: Record<string, string>) {
  return {
    verifyCallbackToken: (key: string, token: string) => tokens[key] === token,
    getInfo: (key: string) => (mcaIds[key] ? { mcaId: mcaIds[key] } : undefined),
    getCallbackTokenMcaId: (key: string) => mcaIds[key],
    touch() {},
  } as any;
}

function mockReq(url: string, headers: Record<string, string>, body: unknown): IncomingMessage {
  const req = Readable.from([JSON.stringify(body)]) as any;
  req.method = 'POST';
  req.url = url;
  req.headers = headers;
  return req as IncomingMessage;
}

function mockRes() {
  const cap: { status?: number; body?: string } = {};
  const res: any = {
    writeHead(status: number) {
      cap.status = status;
      return res;
    },
    end(data?: string) {
      cap.body = data;
    },
  };
  return { res: res as ServerResponse, cap };
}

const OWNER = 'user_owner';
const MEMBER = 'user_member';
const ADMIN = 'user_admin';

function makeHandler() {
  const db = fakeDb(
    [
      { appId: 'app_gh', mcaId: 'mca.github', ownerId: 'work_w', ownerType: 'workspace', scope: 'shared', installedBy: OWNER },
      { appId: 'app_gmail', mcaId: 'mca.google.gmail', ownerId: 'work_w', ownerType: 'workspace', scope: 'shared', installedBy: OWNER },
      // The Gourmeats shape: a private app installed and connected by an admin
      // who is not the workspace owner.
      { appId: 'app_hubspot', mcaId: 'mca.hubspot', ownerId: 'work_w', ownerType: 'workspace', scope: 'personal', installedBy: ADMIN },
      { appId: 'app_legacy', mcaId: 'mca.hubspot', ownerId: 'work_w', ownerType: 'workspace' },
    ],
    [{ workspaceId: 'work_w', ownerId: OWNER }],
  );
  const authManager: any = {
    get: async (userId: string, appId: string) => {
      if (userId === OWNER && appId !== 'app_hubspot') return { USER_ACCESS_TOKEN: `owner-token-${appId}`, USER_LOGIN: 'owner' };
      if (userId === ADMIN && appId === 'app_hubspot') return { ACCESS_TOKEN: 'admin-hubspot-token' };
      return null;
    },
  };
  const mcaService: any = {
    getMcaFromCatalog: async (mcaId: string) =>
      mcaId === 'mca.github'
        ? { auth: { type: 'github-app', userOAuth: true } }
        : { auth: { type: 'oauth2' } },
  };
  const containerManager = fakeContainerManager(
    { app_gh: 'tokGh', app_gmail: 'tokGmail', app_hubspot: 'tokHub', app_legacy: 'tokLegacy' },
    { app_gh: 'mca.github', app_gmail: 'mca.google.gmail', app_hubspot: 'mca.hubspot', app_legacy: 'mca.hubspot' },
  );
  return createMcaCallbackRoutes({ db, authManager, mcaService, containerManager } as any);
}

async function askUserSecrets(segment: string, appId: string, token: string) {
  const handler = makeHandler();
  const url = `/mca/callback/${segment}/secrets/user`;
  const { res, cap } = mockRes();
  await handler(mockReq(url, { 'x-app-id': appId, authorization: `Bearer ${token}` }, {}), res, url);
  return { status: cap.status, body: cap.body ? JSON.parse(cap.body) : undefined };
}

describe('user secrets are those of the member who installed the app (MUW-REQ-29)', () => {
  test("[MUW-AC-24] a shared GitHub app answers a member's tool call with the installer's credential", async () => {
    const grant = issueMcaCallGrant({ appId: 'app_gh', userId: MEMBER, channelId: 'ch_member' });
    const { status, body } = await askUserSecrets(grant, 'app_gh', 'tokGh');
    expect(status).toBe(200);
    expect(body.authenticated).toBe(true);
    expect(body.secrets.USER_ACCESS_TOKEN).toBe('owner-token-app_gh');
  });

  test("a grant issued for another app is refused", async () => {
    const grant = issueMcaCallGrant({ appId: 'app_gmail', userId: OWNER, channelId: 'ch_owner' });
    const { status } = await askUserSecrets(grant, 'app_gh', 'tokGh');
    expect(status).toBe(403);
  });

  test('[MUW-AC-24] a shared app installed by the workspace owner answers with the owner\'s credential', async () => {
    const { body } = await askUserSecrets('app_gmail', 'app_gmail', 'tokGmail');
    expect(body.authenticated).toBe(true);
    expect(body.secrets.USER_ACCESS_TOKEN).toBe('owner-token-app_gmail');
  });

  test('[MUW-AC-24] a private app installed by an admin who is not the workspace owner answers with the installer\'s credential', async () => {
    const { body } = await askUserSecrets('app_hubspot', 'app_hubspot', 'tokHub');
    expect(body.authenticated).toBe(true);
    expect(body.secrets.ACCESS_TOKEN).toBe('admin-hubspot-token');
  });

  test('[MUW-AC-24] the installer\'s credential answers whoever made the tool call', async () => {
    const grant = issueMcaCallGrant({ appId: 'app_hubspot', userId: MEMBER, channelId: 'ch_member' });
    const { body } = await askUserSecrets(grant, 'app_hubspot', 'tokHub');
    expect(body.authenticated).toBe(true);
    expect(body.secrets.ACCESS_TOKEN).toBe('admin-hubspot-token');
  });

  test('[MUW-AC-24] an app with no installer on record has no credentials: the owner\'s are not used', async () => {
    const { body } = await askUserSecrets('app_legacy', 'app_legacy', 'tokLegacy');
    expect(body.authenticated).toBe(false);
    expect(JSON.stringify(body)).not.toContain('owner-token');
  });
});

describe('executeToolViaHttp hands the MCA a callback URL bound to the calling user (003)', () => {
  test('the callback URL carries a grant for context.userId', async () => {
    let seenCallbackUrl = '';
    const httpClient: any = {
      callTool: async (_name: string, _input: unknown, execution: { callbackUrl: string }) => {
        seenCallbackUrl = execution.callbackUrl;
        return { success: true, result: 'ok' };
      },
    };
    const ctx: any = {
      mcas: new Map(),
      httpClients: new Map(),
      config: { serverPort: 10001 },
      containerManager: { touch: () => {} },
      containerBackendHost: 'localhost',
    };
    const managed: any = { appId: 'app_gh', mcaId: 'mca.github', containerKey: 'app_gh', lastUsed: new Date() };

    await executeToolViaHttp(ctx, managed, 'get-user', {}, httpClient, {
      userId: MEMBER,
      channelId: 'ch_member',
      workspaceId: 'work_w',
    });

    const segment = seenCallbackUrl.split('/mca/callback/')[1];
    expect(resolveMcaCallGrant(segment)).toMatchObject({ appId: 'app_gh', userId: MEMBER, channelId: 'ch_member' });
  });
});
