import { describe, expect, test } from 'bun:test';
import type { WsHandler, WsHandlerContext } from '@teros/shared';
import { register } from '../../handlers/domains/setup';
import { createAccountWithPassword } from './create-account';

function fakes(opts: { existing?: string[]; accessGranted?: boolean } = {}) {
  const users: any[] = [];
  const identities: any[] = [];
  const granted: string[] = [];
  const userService = {
    emailExists: async (email: string) => (opts.existing ?? []).includes(email) || users.some((u) => u.profile.email === email),
    createUser: async (p: any) => {
      const user = {
        userId: `user_${users.length + 1}`,
        profile: { email: p.email.toLowerCase(), displayName: p.displayName },
        emailVerified: p.emailVerified,
        role: p.role,
        accessGranted: opts.accessGranted ?? false,
      };
      users.push(user);
      return user;
    },
    grantAccess: async (userId: string) => {
      granted.push(userId);
      return null;
    },
    getByUserId: async () => ({ role: 'admin' }),
  };
  const identityService = {
    getByProvider: async (_type: string, email: string) => identities.find((i) => i.email === email) ?? null,
    createPasswordIdentity: async (p: any) => {
      identities.push(p);
      return p;
    },
  };
  return { users, identities, granted, userService, identityService };
}

const INPUT = { displayName: 'Bob', email: ' Bob@Example.com ', password: 'temporary-1' };

describe('create an account with a password (self-hosted, no email)', () => {
  test('a verified user with access and a password identity: they can sign in with it', async () => {
    const f = fakes();
    const out = await createAccountWithPassword(
      { userService: f.userService as any, identityService: f.identityService as any },
      INPUT,
    );
    expect(out).toEqual({ userId: 'user_1', email: 'bob@example.com', displayName: 'Bob' });
    expect(f.users[0]).toMatchObject({ emailVerified: true, role: 'user' });
    expect(f.identities[0]).toEqual({ userId: 'user_1', email: 'bob@example.com', password: 'temporary-1' });
    expect(f.granted).toEqual(['user_1']);
  });

  test('refuses a taken email, a short password, a bad address and a missing name', async () => {
    const deps = (f: ReturnType<typeof fakes>) => ({
      userService: f.userService as any,
      identityService: f.identityService as any,
    });
    const taken = await createAccountWithPassword(deps(fakes({ existing: ['bob@example.com'] })), INPUT).catch((e) => e);
    expect(taken.code).toBe('EMAIL_EXISTS');
    for (const bad of [
      { ...INPUT, password: 'short' },
      { ...INPUT, email: 'not-an-email' },
      { ...INPUT, displayName: '  ' },
    ]) {
      const f = fakes();
      expect((await createAccountWithPassword(deps(f), bad).catch((e) => e)).code).toBe('INVALID_INPUT');
      expect(f.users).toEqual([]);
    }
  });

  test('with an email service an admin can still create the account', async () => {
    const f = fakes();
    const handlers = new Map<string, WsHandler<any, any>>();
    register({ register: (a: string, h: WsHandler<any, any>) => handlers.set(a, h) } as any, {
      db: {} as any,
      setupService: { capabilities: () => ({ email: true }) } as any,
      userService: f.userService as any,
      identityService: f.identityService as any,
      isCloud: () => false,
    });
    const ctx = { userId: 'admin_1', sessionId: 's', ip: '127.0.0.1' } as WsHandlerContext;
    const out = await handlers.get('setup.create-account')!(ctx, INPUT);
    expect(out).toEqual({ userId: 'user_1', email: 'bob@example.com', displayName: 'Bob' });
    expect(f.granted).toEqual(['user_1']);
  });
});

describe('setup.create-account', () => {
  const ctx = { userId: 'admin_1', sessionId: 's', ip: '127.0.0.1' } as WsHandlerContext;

  function mount(role: string, isCloud = false) {
    const f = fakes();
    const handlers = new Map<string, WsHandler<any, any>>();
    register({ register: (a: string, h: WsHandler<any, any>) => handlers.set(a, h) } as any, {
      db: {} as any,
      setupService: { capabilities: () => ({ email: false }) } as any,
      userService: { ...f.userService, getByUserId: async () => ({ role }) } as any,
      identityService: f.identityService as any,
      isCloud: () => isCloud,
    });
    return { f, run: (data: unknown) => handlers.get('setup.create-account')!(ctx, data) };
  }

  test('an admin creates it; anyone else and the cloud are refused', async () => {
    const admin = mount('admin');
    expect(await admin.run(INPUT)).toMatchObject({ email: 'bob@example.com' });
    const user = mount('user');
    expect((await user.run(INPUT).catch((e) => e)).code).toBe('FORBIDDEN');
    expect(user.f.users).toEqual([]);
    const cloud = mount('admin', true);
    expect((await cloud.run(INPUT).catch((e) => e)).code).toBe('NOT_AVAILABLE_IN_EDITION');
    expect(cloud.f.users).toEqual([]);
  });
});
