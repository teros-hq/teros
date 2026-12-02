import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SecretsManager } from './secrets-manager';

let base: string;

function writeSystem(name: string, value: unknown) {
  mkdirSync(join(base, 'system'), { recursive: true });
  writeFileSync(join(base, 'system', `${name}.json`), JSON.stringify(value));
}

function writeMca(mcaId: string, value: unknown) {
  mkdirSync(join(base, 'mcas', mcaId), { recursive: true });
  writeFileSync(join(base, 'mcas', mcaId, 'credentials.json'), JSON.stringify(value));
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-secrets-'));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('SecretsManager file behaviour', () => {
  test('throws before load', () => {
    const sm = new SecretsManager(base);
    expect(() => sm.system('openai')).toThrow('Secrets not loaded');
    expect(() => sm.mca('mca.x')).toThrow('Secrets not loaded');
  });

  test('loads system and app files, skips example files', async () => {
    writeSystem('openai', { apiKey: 'k1' });
    writeSystem('email.example', { resendApiKey: 'nope' });
    writeMca('mca.perplexity', { APIKEY: 'p1' });
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.system('openai')).toEqual({ apiKey: 'k1' });
    expect(sm.system('email.example')).toBeUndefined();
    expect(sm.system('email')).toBeUndefined();
    expect(sm.mca('mca.perplexity')).toEqual({ APIKEY: 'p1' });
    expect(sm.hasSystem('openai')).toBe(true);
    expect(sm.hasSystem('email')).toBe(false);
    expect(sm.hasMCA('mca.perplexity')).toBe(true);
    expect(sm.hasMCA('mca.other')).toBe(false);
  });

  test('missing directories load as empty', async () => {
    const sm = new SecretsManager(join(base, 'nothing'));
    await sm.load();
    expect(sm.system('openai')).toBeUndefined();
    expect(sm.mca('mca.x')).toBeUndefined();
  });

  test('cached values do not change when a file changes until reload', async () => {
    writeSystem('openai', { apiKey: 'k1' });
    const sm = new SecretsManager(base);
    await sm.load();
    writeSystem('openai', { apiKey: 'k2' });
    expect(sm.system('openai')).toEqual({ apiKey: 'k1' });
    await sm.reload();
    expect(sm.system('openai')).toEqual({ apiKey: 'k2' });
  });

  test('fresh reads see new and deleted files', async () => {
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.getMcaFresh('mca.x')).toBeUndefined();
    writeMca('mca.x', { A: '1' });
    expect(sm.mca('mca.x')).toBeUndefined();
    expect(sm.getMcaFresh('mca.x')).toEqual({ A: '1' });
    expect(sm.mca('mca.x')).toEqual({ A: '1' });
    rmSync(join(base, 'mcas', 'mca.x'), { recursive: true });
    expect(sm.getMcaFresh('mca.x')).toBeUndefined();
    expect(sm.mca('mca.x')).toBeUndefined();
    writeSystem('costs', { apiKey: 'c' });
    expect(sm.getSystemFresh('costs')).toEqual({ apiKey: 'c' });
  });

  test('a parse error on a fresh read keeps the last good value cached', async () => {
    writeMca('mca.x', { A: '1' });
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.mca('mca.x')).toEqual({ A: '1' });
    writeFileSync(join(base, 'mcas', 'mca.x', 'credentials.json'), '{nope');
    expect(sm.getMcaFresh('mca.x')).toEqual({ A: '1' });
    expect(sm.mca('mca.x')).toEqual({ A: '1' });
  });

  test('require throws with the expected file path', async () => {
    const sm = new SecretsManager(base);
    await sm.load();
    expect(() => sm.requireSystem('openai')).toThrow(join(base, 'system', 'openai.json'));
    expect(() => sm.requireMCA('mca.x')).toThrow(join(base, 'mcas', 'mca.x', 'credentials.json'));
    expect(sm.getSystemOptional('openai')).toBeUndefined();
  });

  test('invalid JSON fails the load', async () => {
    mkdirSync(join(base, 'system'), { recursive: true });
    writeFileSync(join(base, 'system', 'bad.json'), '{nope');
    const sm = new SecretsManager(base);
    await expect(sm.load()).rejects.toThrow('Invalid JSON');
  });
});
