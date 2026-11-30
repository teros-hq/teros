import { describe, expect, test } from 'bun:test';
import { InstallSettingsStore } from './install-settings-store';

const V1 = Buffer.from('11'.repeat(32), 'hex');
const V2 = Buffer.from('22'.repeat(32), 'hex');

const WRITTEN_BEFORE_KEY_VERSIONS = {
  _id: 'system:email',
  kind: 'system',
  name: 'email',
  data: '4334f374b25e062161a5d4754fd65527d8534cd6202e100b2e0f8f029749eee904d7be2b4458139f0e6de9c4253a310d8c25d749cd90e21789dca2cc23a640776da0c63b5e90db0a8e656564057e0bbc',
  iv: '5496f0ca727045873fe5d71f76384be3',
  tag: '3eecd1809a1528165f5613a972cbc0e3',
  updatedBy: 'u_admin',
};

function fakeDb(initial: any[] = []) {
  const rows = new Map<string, any>(initial.map((r) => [r._id, { ...r }]));
  const coll = {
    find: () => ({ toArray: async () => [...rows.values()] }),
    updateOne: async (q: { _id: string }, u: { $set: Record<string, any> }) => {
      rows.set(q._id, { _id: q._id, ...(rows.get(q._id) ?? {}), ...u.$set });
    },
    deleteOne: async (q: { _id: string }) => {
      rows.delete(q._id);
    },
  };
  return { rows, db: { collection: () => coll } as any };
}

const ring = (keys: Record<number, Buffer>) => (version: number) => {
  const key = keys[version];
  if (!key) throw new Error(`no system key for version ${version}`);
  return key;
};

describe('install settings and system key versions', () => {
  test('a value saved by an install from before key versions still decrypts', async () => {
    const { db } = fakeDb([WRITTEN_BEFORE_KEY_VERSIONS]);
    const store = new InstallSettingsStore(db, ring({ 1: V1 }), () => 1);
    await store.load();
    expect(store.get('system', 'email')).toEqual({ resendApiKey: 're_fixture', fromEmail: 'teros@example.org', fromName: 'Teros' });
  });

  test('after the system key is rotated, old values still decrypt and new ones use the current version', async () => {
    const { db, rows } = fakeDb([WRITTEN_BEFORE_KEY_VERSIONS]);
    const store = new InstallSettingsStore(db, ring({ 1: V1, 2: V2 }), () => 2);
    await store.load();
    expect(store.get('system', 'email')?.resendApiKey).toBe('re_fixture');

    await store.save('system', 'signin.google', { CLIENT_ID: 'id-1', CLIENT_SECRET: 's-1' }, 'u_admin');
    expect(rows.get('system:signin.google').keyVersion).toBe(2);

    const again = new InstallSettingsStore(db, ring({ 1: V1, 2: V2 }), () => 2);
    await again.load();
    expect(again.get('system', 'signin.google')).toEqual({ CLIENT_ID: 'id-1', CLIENT_SECRET: 's-1' });
    expect(again.get('system', 'email')?.fromEmail).toBe('teros@example.org');

    const onlyOld = new InstallSettingsStore(db, ring({ 1: V1 }), () => 1);
    await onlyOld.load();
    expect(onlyOld.get('system', 'signin.google')).toBeUndefined();
  });
});
