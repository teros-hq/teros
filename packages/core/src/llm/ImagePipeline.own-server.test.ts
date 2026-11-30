import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ImagePipeline } from './ImagePipeline';
import { fetchFollowingRedirectsSafely, ownServerFetchUrl } from './safe-fetch';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==',
  'base64',
);

const saved: Record<string, string | undefined> = {};
let savedFetch: typeof fetch;
const KEYS = ['PORT', 'STATIC_BASE_URL', 'SERVER_BASE_URL'];

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  savedFetch = globalThis.fetch;
  globalThis.fetch = Bun.fetch;
});

afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function env(values: Record<string, string | undefined>) {
  for (const k of KEYS) {
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
}

describe('ownServerFetchUrl', () => {
  it('fetches an upload of a Compose install from the port the backend listens on', () => {
    env({ PORT: '3000', STATIC_BASE_URL: 'http://localhost:10001/static', SERVER_BASE_URL: 'http://localhost:10001' });
    expect(ownServerFetchUrl('http://localhost:10001/static/uploads/a-1.png')).toBe('http://127.0.0.1:3000/static/uploads/a-1.png');
    expect(ownServerFetchUrl('http://localhost:10001/objects/obj_abc?x=1')).toBe('http://127.0.0.1:3000/objects/obj_abc?x=1');
  });

  it('follows a shifted port block', () => {
    env({ PORT: '3000', STATIC_BASE_URL: 'http://localhost:10003/static' });
    expect(ownServerFetchUrl('http://localhost:10003/static/uploads/b.jpg')).toBe('http://127.0.0.1:3000/static/uploads/b.jpg');
    expect(ownServerFetchUrl('http://localhost:10001/static/uploads/b.jpg')).toBe('http://localhost:10001/static/uploads/b.jpg');
  });

  it('leaves a public backend address as it is', () => {
    env({ PORT: '3000', STATIC_BASE_URL: 'https://teros.example.com/static', SERVER_BASE_URL: 'https://teros.example.com' });
    for (const u of ['https://teros.example.com/static/uploads/a.png', 'https://teros.example.com/objects/obj_1', 'https://cdn.example.com/x.png']) {
      expect(ownServerFetchUrl(u)).toBe(u);
    }
  });

  it('leaves a backend that runs on its published port as it is', () => {
    env({ PORT: '3000', STATIC_BASE_URL: 'http://localhost:3000/static' });
    expect(ownServerFetchUrl('http://localhost:3000/static/uploads/a.png')).toBe('http://localhost:3000/static/uploads/a.png');
  });

  it('leaves everything as it is without a port or a base', () => {
    env({ STATIC_BASE_URL: 'http://localhost:10001/static' });
    expect(ownServerFetchUrl('http://localhost:10001/static/uploads/a.png')).toBe('http://localhost:10001/static/uploads/a.png');
    env({ PORT: '3000' });
    expect(ownServerFetchUrl('http://localhost:10001/static/uploads/a.png')).toBe('http://localhost:10001/static/uploads/a.png');
    expect(ownServerFetchUrl('not a url')).toBe('not a url');
  });
});

describe('ImagePipeline on a Compose install', () => {
  it('reads an image the person uploaded through the published address', async () => {
    const backend = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === '/static/uploads/photo.png'
          ? new Response(PNG, { headers: { 'Content-Type': 'image/png' } })
          : new Response('no', { status: 404 }),
    });
    const closed = Bun.serve({ port: 0, fetch: () => new Response('') });
    const publishedPort = closed.port;
    closed.stop(true);
    try {
      env({ PORT: String(backend.port), STATIC_BASE_URL: `http://localhost:${publishedPort}/static` });
      const pipeline = new ImagePipeline({ allowedDomains: ['localhost'] });
      const url = `http://localhost:${publishedPort}/static/uploads/photo.png`;
      const out = await pipeline.processImages([{ type: 'file', url, mime: 'image/png' } as any], 'openai');
      expect(out.get(url)?.base64.length ?? 0).toBeGreaterThan(0);
    } finally {
      backend.stop(true);
    }
  });
});

describe('document download on a Compose install', () => {
  it('reads a document the person uploaded through the published address', async () => {
    const backend = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === '/static/uploads/notes.txt' ? new Response('hello') : new Response('no', { status: 404 }),
    });
    const closed = Bun.serve({ port: 0, fetch: () => new Response('') });
    const publishedPort = closed.port;
    closed.stop(true);
    try {
      env({ PORT: String(backend.port), STATIC_BASE_URL: `http://localhost:${publishedPort}/static` });
      const res = await fetchFollowingRedirectsSafely(`http://localhost:${publishedPort}/static/uploads/notes.txt`, { isValidUrl: () => true });
      expect(await res.text()).toBe('hello');
    } finally {
      backend.stop(true);
    }
  });
});
