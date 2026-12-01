import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from './secrets-manager';

const DATABASE = { uri: 'mongodb://db.internal:27017', database: 'teros' };
const AUTH = { sessionTokenSecret: 'a'.repeat(64) };
const ENCRYPTION = { masterKey: '0'.repeat(64) };

let base: string;
let sm: SecretsManager;

function writeSystem(name: string, value: unknown) {
  mkdirSync(join(base, 'system'), { recursive: true });
  writeFileSync(join(base, 'system', `${name}.json`), JSON.stringify(value));
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'teros-secrets-system-'));
  writeSystem('database', DATABASE);
  writeSystem('auth', AUTH);
  writeSystem('encryption', ENCRYPTION);
  sm = new SecretsManager(base);
  await sm.load();
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('SecretsManager system secrets', () => {
  test('loads the database secret with its exact values', () => {
    expect(sm.system('database')).toEqual(DATABASE);
    expect(sm.requireSystem('database')).toEqual(DATABASE);
  });

  test('loads the auth secret', () => {
    expect(sm.system('auth')).toEqual(AUTH);
  });

  test('loads the encryption masterKey as 32 bytes of hex', () => {
    expect(sm.system('encryption')).toEqual(ENCRYPTION);
    expect(sm.system('encryption')?.masterKey).toMatch(/^[0-9a-f]{64}$/);
  });

  test('hasSystem is true only for the files on disk', () => {
    expect(sm.hasSystem('database')).toBe(true);
    expect(sm.hasSystem('non-existent')).toBe(false);
  });

  test('a missing secret is undefined and requireSystem throws with its path', () => {
    expect(sm.system('non-existent')).toBeUndefined();
    expect(() => sm.requireSystem('non-existent')).toThrow(join(base, 'system', 'non-existent.json'));
  });

  test('validateSecret accepts the loaded shape and rejects missing or empty keys', () => {
    const db = sm.requireSystem('database');

    expect(() => sm.validateSecret(db, ['uri', 'database'], 'database')).not.toThrow();
    expect(() => sm.validateSecret(db, ['uri', 'missing-key'], 'database')).toThrow(
      "Missing required key 'missing-key' in secret 'database'",
    );
    expect(() => sm.validateSecret({ uri: '', database: 'teros' }, ['uri'], 'database')).toThrow(
      "Empty value for required key 'uri' in secret 'database'",
    );
  });
});
