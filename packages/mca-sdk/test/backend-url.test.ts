import { afterEach, describe, expect, it } from 'bun:test';
import { requireBackendUrl, requireRedirectUri } from '../src/backend-url';

const PREVIOUS = process.env.MCA_BACKEND_URL;

afterEach(() => {
  if (PREVIOUS === undefined) delete process.env.MCA_BACKEND_URL;
  else process.env.MCA_BACKEND_URL = PREVIOUS;
});

describe('requireBackendUrl', () => {
  it('[BURL-AC-1] refuses a missing MCA_BACKEND_URL', () => {
    delete process.env.MCA_BACKEND_URL;
    expect(() => requireBackendUrl()).toThrow(/MCA_BACKEND_URL/);
    try {
      requireBackendUrl();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain('https://be.teros.ai');
    }
  });

  it('[BURL-AC-1] refuses a blank MCA_BACKEND_URL', () => {
    process.env.MCA_BACKEND_URL = '   ';
    expect(() => requireBackendUrl()).toThrow(/MCA_BACKEND_URL/);
    expect(() => requireBackendUrl()).toThrow(/Teros host/);
  });

  it('[BURL-AC-1] returns the configured origin', () => {
    process.env.MCA_BACKEND_URL = ' http://localhost:10001 ';
    expect(requireBackendUrl()).toBe('http://localhost:10001');
  });
});

describe('requireRedirectUri', () => {
  it('[BURL-AC-3] refuses a missing redirect URI', () => {
    expect(() => requireRedirectUri(undefined)).toThrow(/REDIRECT_URIS/);
    expect(() => requireRedirectUri('  ')).toThrow(/Teros host/);
  });

  it('[BURL-AC-3] uses a plain URL and the first JSON entry', () => {
    expect(requireRedirectUri('https://example.com/auth/callback')).toBe(
      'https://example.com/auth/callback',
    );
    expect(requireRedirectUri('["https://a.example/cb","https://b.example/cb"]')).toBe(
      'https://a.example/cb',
    );
  });
});
