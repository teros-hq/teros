import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { setInstallSettingsSource } from './install-settings';
import { SecretsManager } from './secrets-manager';

let base: string;
const saved = new Map<string, Record<string, any>>();

function writeSystem(name: string, value: unknown) {
  mkdirSync(join(base, 'system'), { recursive: true });
  writeFileSync(join(base, 'system', `${name}.json`), JSON.stringify(value));
}

function writeMca(mcaId: string, value: unknown) {
  mkdirSync(join(base, 'mcas', mcaId), { recursive: true });
  writeFileSync(join(base, 'mcas', mcaId, 'credentials.json'), JSON.stringify(value));
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'teros-sources-'));
  saved.clear();
  setInstallSettingsSource({ get: (kind, name) => saved.get(`${kind}:${name}`) });
});

afterEach(() => {
  setInstallSettingsSource(null);
  rmSync(base, { recursive: true, force: true });
});

describe('SecretsManager with settings saved in the product', () => {
  test('a saved setting answers when there is no file', async () => {
    saved.set('system:transcription', { provider: 'whisper' });
    saved.set('mca:mca.perplexity', { APIKEY: 'saved' });
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.system('transcription')).toEqual({ provider: 'whisper' });
    expect(sm.mca('mca.perplexity')).toEqual({ APIKEY: 'saved' });
    expect(sm.hasSystem('transcription')).toBe(true);
    expect(sm.hasMCA('mca.perplexity')).toBe(true);
    expect(sm.sourceOf('system', 'transcription')).toBe('product');
    expect(sm.getMcaFresh('mca.perplexity')).toEqual({ APIKEY: 'saved' });
    expect(sm.getSystemFresh('transcription')).toEqual({ provider: 'whisper' });
    expect(sm.requireMCA('mca.perplexity')).toEqual({ APIKEY: 'saved' });
  });

  test('a file wins over a saved setting, whole', async () => {
    writeSystem('transcription', { provider: 'elevenlabs' });
    writeMca('mca.perplexity', { APIKEY: 'file' });
    saved.set('system:transcription', { provider: 'whisper', whisper: { apiKey: 'x' } });
    saved.set('mca:mca.perplexity', { APIKEY: 'saved' });
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.system('transcription')).toEqual({ provider: 'elevenlabs' });
    expect(sm.mca('mca.perplexity')).toEqual({ APIKEY: 'file' });
    expect(sm.sourceOf('mca', 'mca.perplexity')).toBe('file');
    expect(sm.getMcaFresh('mca.perplexity')).toEqual({ APIKEY: 'file' });
  });

  test('a setting saved after start is seen at once, no reload', async () => {
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.system('openai')).toBeUndefined();
    expect(sm.sourceOf('system', 'openai')).toBeUndefined();
    saved.set('system:openai', { apiKey: 'late' });
    expect(sm.system('openai')).toEqual({ apiKey: 'late' });
  });

  test('without a source the manager behaves as files only', async () => {
    setInstallSettingsSource(null);
    const sm = new SecretsManager(base);
    await sm.load();
    expect(sm.system('transcription')).toBeUndefined();
    expect(sm.hasMCA('mca.perplexity')).toBe(false);
    expect(sm.getMcaFresh('mca.perplexity')).toBeUndefined();
  });
});
