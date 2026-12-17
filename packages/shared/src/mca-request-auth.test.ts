/**
 * Contract — the backend→MCA signature binds the whole order (MCASIG).
 *
 * Pure tests of the shared signer/verifier and the replay guard. The HTTP
 * paths are covered in packages/mca-sdk/test/request-integrity.test.ts and
 * packages/backend/tests/unit/mca-http-client-integrity.test.ts.
 */

import { describe, expect, it } from 'bun:test';
import {
  buildSignaturePayload,
  canonicalToolArguments,
  hashToolArguments,
  MCA_REQUEST_WINDOW_MS,
  type McaRequestAuthPayload,
  McaToolCallReplayGuard,
  signRequest,
  verifyRequest,
} from './mca-request-auth';

const SECRET = 'a'.repeat(64);
const NOW = 1_765_000_000_000;

function payload(overrides: Partial<McaRequestAuthPayload> = {}): McaRequestAuthPayload {
  return {
    userId: 'user_1',
    workspaceId: 'ws_1',
    appId: 'app_1',
    toolCallId: 'tc_1',
    tool: 'read-file',
    argsHash: hashToolArguments({ path: '/workspace/a.txt' }),
    signedAt: NOW,
    ...overrides,
  };
}

describe('MCASIG — signed payload', () => {
  it('[MCASIG-AC-1] a signature for one tool does not verify for another tool', () => {
    const signature = signRequest(payload({ tool: 'read-file' }), SECRET);
    expect(verifyRequest(payload({ tool: 'read-file' }), signature, SECRET)).toBe(true);
    expect(verifyRequest(payload({ tool: 'delete-file' }), signature, SECRET)).toBe(false);
  });

  it('[MCASIG-AC-2] arguments different from the signed ones do not verify', () => {
    const signed = { path: '/workspace/a.txt', recursive: false };
    const signature = signRequest(payload({ argsHash: hashToolArguments(signed) }), SECRET);

    const changedValue = { path: '/etc/passwd', recursive: false };
    const addedKey = { path: '/workspace/a.txt', recursive: false, force: true };
    for (const args of [changedValue, addedKey]) {
      expect(verifyRequest(payload({ argsHash: hashToolArguments(args) }), signature, SECRET)).toBe(false);
    }
  });

  it('[MCASIG-AC-2] the same arguments in another key order verify', () => {
    const signature = signRequest(
      payload({ argsHash: hashToolArguments({ a: 1, b: { y: [1, { q: 1, p: 2 }], x: 'z' } }) }),
      SECRET,
    );
    const reordered = { b: { x: 'z', y: [1, { p: 2, q: 1 }] }, a: 1 };
    expect(verifyRequest(payload({ argsHash: hashToolArguments(reordered) }), signature, SECRET)).toBe(true);
  });

  it('[MCASIG-AC-2] canonical arguments are the wire value: undefined fields drop, missing args are {}', () => {
    expect(canonicalToolArguments({ b: 1, a: undefined, c: [undefined] })).toBe('{"b":1,"c":[null]}');
    expect(hashToolArguments(undefined)).toBe(hashToolArguments({}));
    expect(hashToolArguments(null)).toBe(hashToolArguments({}));
    // What the backend hashes before sending equals what the MCA hashes after parsing.
    const sent = { when: new Date(NOW), n: 1e21, s: 'ñ ', nested: { z: 1, a: undefined } };
    const received = JSON.parse(JSON.stringify(sent));
    expect(hashToolArguments(received)).toBe(hashToolArguments(sent));
  });

  it('[MCASIG-AC-4] signedAt is part of the signature', () => {
    const signature = signRequest(payload({ signedAt: NOW }), SECRET);
    expect(verifyRequest(payload({ signedAt: NOW + 1 }), signature, SECRET)).toBe(false);
  });

  it('[MCASIG-AC-1] field boundaries cannot be shifted between fields', () => {
    const a = buildSignaturePayload(payload({ appId: 'app', toolCallId: 'x:tc' }));
    const b = buildSignaturePayload(payload({ appId: 'app:x', toolCallId: 'tc' }));
    expect(a).not.toBe(b);
  });

  it('[MCASIG-AC-1] signing fails closed when a field is missing or malformed', () => {
    expect(() => signRequest(payload({ tool: '' }), SECRET)).toThrow();
    expect(() => signRequest(payload({ argsHash: 'not-a-hash' }), SECRET)).toThrow();
    expect(() => signRequest(payload({ signedAt: Number.NaN }), SECRET)).toThrow();
    expect(() => signRequest(payload({ workspaceId: '' }), SECRET)).toThrow();
    expect(verifyRequest(payload({ tool: '' }), 'x'.repeat(64), SECRET)).toBe(false);
  });
});

describe('MCASIG — replay guard', () => {
  it('[MCASIG-AC-3] the same toolCallId is accepted once', () => {
    const guard = new McaToolCallReplayGuard(MCA_REQUEST_WINDOW_MS, () => NOW);
    expect(guard.accept('tc_1', NOW)).toBe('accepted');
    expect(guard.accept('tc_1', NOW)).toBe('running');
    guard.complete('tc_1');
    expect(guard.accept('tc_1', NOW)).toBe('replayed');
    expect(guard.accept('tc_2', NOW)).toBe('accepted');
  });

  it('[MCASIG-AC-8] a released id (the call was cancelled before it finished) is accepted again; a completed one never is', () => {
    const guard = new McaToolCallReplayGuard(MCA_REQUEST_WINDOW_MS, () => NOW);
    expect(guard.accept('tc_1', NOW)).toBe('accepted');
    guard.release('tc_1');
    expect(guard.accept('tc_1', NOW + 1)).toBe('accepted');
    guard.complete('tc_1');
    guard.release('tc_1');
    expect(guard.accept('tc_1', NOW + 2)).toBe('replayed');
  });

  it('[MCASIG-AC-4] signedAt outside the window is rejected in either direction', () => {
    const guard = new McaToolCallReplayGuard(MCA_REQUEST_WINDOW_MS, () => NOW);
    expect(guard.accept('old', NOW - 6 * 60_000)).toBe('expired');
    expect(guard.accept('future', NOW + 6 * 60_000)).toBe('expired');
    expect(guard.accept('edge', NOW - MCA_REQUEST_WINDOW_MS)).toBe('accepted');
  });

  it('[MCASIG-AC-3] a remembered id is still rejected until it leaves the window, then forgotten', () => {
    let now = NOW;
    const guard = new McaToolCallReplayGuard(MCA_REQUEST_WINDOW_MS, () => now);
    expect(guard.accept('tc_1', NOW)).toBe('accepted');
    guard.complete('tc_1');
    now = NOW + MCA_REQUEST_WINDOW_MS;
    expect(guard.accept('tc_1', NOW)).toBe('replayed');
    now = NOW + MCA_REQUEST_WINDOW_MS + 61_000;
    expect(guard.accept('tc_1', NOW)).toBe('expired');
    expect(guard.accept('tc_new', now)).toBe('accepted');
    expect(guard.size).toBe(1);
  });
});
