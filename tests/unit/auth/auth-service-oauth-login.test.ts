import { beforeEach, describe, expect, it } from 'bun:test';
import { AuthService, type OAuthLoginParams } from '../../../packages/backend/src/auth/auth-service';
import { InMemoryDb } from '../../../packages/backend/tests/unit/_in-memory-db';

const PARAMS: OAuthLoginParams = {
  provider: 'google',
  providerUserId: 'g-123',
  email: 'User@Test.Local',
  emailVerified: true,
  displayName: 'Test User',
};

let db: InMemoryDb;
let auth: AuthService;

const users = () => db.collection('users').docs;
const identities = () => db.collection('user_identities').docs;
const sessions = () => db.collection('user_sessions').docs;

function seedUser(over: Record<string, unknown> = {}) {
  db.seed('users', [
    {
      userId: 'user_existing',
      status: 'active',
      emailVerified: true,
      profile: { email: 'user@test.local', displayName: 'Test User' },
      ...over,
    },
  ]);
}

function seedIdentity(over: Record<string, unknown> = {}) {
  db.seed('user_identities', [
    {
      _id: 'idn_existing',
      userId: 'user_existing',
      type: 'google',
      providerUserId: 'g-123',
      email: 'user@test.local',
      status: 'active',
      data: {},
      ...over,
    },
  ]);
}

beforeEach(() => {
  db = new InMemoryDb();
  auth = new AuthService(db as never);
});

describe('loginWithOAuth — routing & linking', () => {
  it('logs into an existing OAuth identity without creating a user', async () => {
    seedUser();
    seedIdentity();

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(true);
    expect(res.user?.userId).toBe('user_existing');
    expect(users()).toHaveLength(1);
    expect(sessions().map((s) => s.userId)).toEqual(['user_existing']);
  });

  it('blocks an existing-identity login when the user is suspended', async () => {
    seedUser({ status: 'suspended' });
    seedIdentity();

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('account_suspended');
    expect(sessions()).toHaveLength(0);
  });

  it('returns identity_not_found when the linked user is missing', async () => {
    seedIdentity({ userId: 'user_ghost' });

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('identity_not_found');
    expect(sessions()).toHaveLength(0);
  });

  it('auto-links to the EXISTING user when the email already has an identity (no duplicate user)', async () => {
    seedUser({ profile: { email: 'other@test.local', displayName: 'Test User' } });
    seedIdentity({ type: 'password', providerUserId: 'user@test.local' });

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(true);
    expect(res.user?.userId).toBe('user_existing');
    expect(users()).toHaveLength(1);
    const google = identities().find((i) => i.type === 'google');
    expect(google?.userId).toBe('user_existing');
    expect(sessions().map((s) => s.userId)).toEqual(['user_existing']);
  });

  it('blocks auto-link when the matched user is suspended (anti account-takeover)', async () => {
    seedUser({ status: 'suspended' });

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('account_suspended');
    expect(sessions()).toHaveLength(0);
  });

  it('refuses a revoked OAuth identity without a session', async () => {
    seedUser();
    seedIdentity({ status: 'revoked' });

    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(false);
    expect(res.errorCode).toBe('identity_revoked');
    expect(sessions()).toHaveLength(0);
  });

  it('creates one verified user + identity + session for an unseen email', async () => {
    const res = await auth.loginWithOAuth(PARAMS);

    expect(res.success).toBe(true);
    expect(users()).toHaveLength(1);
    const [user] = users();
    expect(user.emailVerified).toBe(true);
    expect(user.profile.email).toBe('user@test.local');
    expect(identities().map((i) => [i.type, i.providerUserId, i.userId])).toEqual([
      ['google', 'g-123', user.userId],
    ]);
    expect(sessions().map((s) => s.userId)).toEqual([user.userId]);
  });

  it('backfills the avatar on existing login when the user has none and the provider sends one', async () => {
    seedUser();
    seedIdentity();

    await auth.loginWithOAuth({ ...PARAMS, avatarUrl: 'https://provider/pic.png' });

    expect(users()[0].profile.avatarUrl).toBe('https://provider/pic.png');
  });

  it('does NOT overwrite an existing avatar', async () => {
    seedUser({ profile: { email: 'user@test.local', displayName: 'Test User', avatarUrl: 'https://existing/pic.png' } });
    seedIdentity();

    await auth.loginWithOAuth({ ...PARAMS, avatarUrl: 'https://provider/pic.png' });

    expect(users()[0].profile.avatarUrl).toBe('https://existing/pic.png');
  });
});
