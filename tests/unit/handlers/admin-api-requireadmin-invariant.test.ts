import { describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const ADMIN_API_DIR = resolve(__dirname, '../../../packages/backend/src/handlers/domains/admin-api');

const files = readdirSync(ADMIN_API_DIR).filter(
  (f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts',
);

const unusable: any = new Proxy(function () {}, {
  get: (_t, prop) => (prop === 'then' ? undefined : unusable),
  apply: () => {
    throw new Error('dependency used before the admin gate');
  },
  construct: () => unusable,
});

const plainUserDb: any = {
  collection: (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, method) =>
          name === 'users' && method === 'findOne'
            ? async () => ({ userId: 'u_plain', role: 'user' })
            : () => {
                throw new Error(`db ${name}.${String(method)} used before the admin gate`);
              },
      },
    ),
};

describe('admin-api authorization gate invariant (TER-447)', () => {
  it('every admin-api handler rejects a plain user with FORBIDDEN', async () => {
    const leaks: string[] = [];
    let handlerCount = 0;

    for (const file of files) {
      const mod = await import(resolve(ADMIN_API_DIR, file));
      for (const [name, factory] of Object.entries(mod)) {
        if (!/^create\w+Handler$/.test(name) || typeof factory !== 'function') continue;
        handlerCount++;
        const handler = (factory as any)(plainUserDb, unusable, unusable, unusable, unusable);
        try {
          await handler({ userId: 'u_plain' }, {});
          leaks.push(`${file}:${name} resolved`);
        } catch (err: any) {
          if (err?.code !== 'FORBIDDEN') leaks.push(`${file}:${name} ${err?.message}`);
        }
      }
    }

    expect(handlerCount).toBeGreaterThan(60);
    expect(leaks).toEqual([]);
  });
});
