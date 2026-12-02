/**
 * Test — mapping of the callback 401 to code CALLBACK_TOKEN_INVALID (TER-389).
 *
 * When the backend rejects a call to /secrets/* with 401 (MCA_CALLBACK_TOKEN
 * out of sync), the client must mark the error with code 'CALLBACK_TOKEN_INVALID'
 * so that consumers (e.g. the email watcher) can stop cleanly
 * instead of hammering the endpoint. Other statuses keep BACKEND_ERROR.
 *
 * Faithful boundary: mocks fetch returning the backend's real body.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { McaBackendClient } from '../src/backend-client';

const originalFetch = global.fetch;

function mockFetchOnce(status: number, body: unknown): void {
  global.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

function makeClient(): McaBackendClient {
  return new McaBackendClient({
    callbackUrl: 'http://backend.test',
    appId: 'app_test',
    mcaId: 'mca.google.gmail',
    callbackToken: 'stale-token',
  });
}

afterEach(() => {
  global.fetch = originalFetch;
});

describe('backend-client 401 → CALLBACK_TOKEN_INVALID', () => {
  it('marca code CALLBACK_TOKEN_INVALID en un 401 de /secrets/user', async () => {
    mockFetchOnce(401, { error: 'Invalid or missing MCA_CALLBACK_TOKEN' });
    let caught: any;
    try {
      await makeClient().getUserSecrets();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe('CALLBACK_TOKEN_INVALID');
    expect(caught.statusCode).toBe(401);
    // The backend upstream message is preserved.
    expect(caught.message).toContain('Invalid or missing MCA_CALLBACK_TOKEN');
  });

  it('mantiene BACKEND_ERROR en errores no-401 (p.ej. 500)', async () => {
    mockFetchOnce(500, { error: 'internal' });
    let caught: any;
    try {
      await makeClient().getSystemSecrets();
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught.code).toBe('BACKEND_ERROR');
    expect(caught.statusCode).toBe(500);
  });
});
