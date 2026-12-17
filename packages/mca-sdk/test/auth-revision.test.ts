import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { MCA_AUTH_REVISION } from '@teros/shared';
import { McaHttpServer } from '../src/http-server';

let server: McaHttpServer;
let baseUrl: string;

beforeAll(async () => {
  server = new McaHttpServer({ id: 'mca.test.revision', name: 'Revision', version: '1.0.0', port: 0, host: '127.0.0.1' });
  await server.start();
  baseUrl = `http://127.0.0.1:${(server as any).server.address().port}`;
});

afterAll(async () => {
  await server.stop();
});

describe('MCA auth revision on /health', () => {
  it('announces the auth protocol revision the backend checks before it sends a tool call', async () => {
    const res = await fetch(`${baseUrl}/health`);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(MCA_AUTH_REVISION).toBe(2);
    expect(body.authRevision).toBe(MCA_AUTH_REVISION);
  });
});
