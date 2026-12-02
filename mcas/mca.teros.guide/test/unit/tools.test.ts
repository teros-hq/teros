/**
 * Tool handlers. They BITE: they assert the exact payload (not "it was called"),
 * cover the error path (invalid / missing topic) and the index shape
 * (list must NOT leak the body — that is what keeps the index cheap).
 */

import { describe, expect, test } from 'bun:test';
import { GUIDE_TOPICS } from '../../src/content/topics';
import { getGuideSection } from '../../src/tools/get-section';
import { healthCheck } from '../../src/tools/health-check';
import { listGuideTopics } from '../../src/tools/list-topics';

// These tools do not use the ToolContext (no secrets/network). An empty stub is enough.
// biome-ignore lint/suspicious/noExplicitAny: context not used by these handlers
const CTX: any = {};

describe('list-guide-topics', () => {
  test('devuelve el índice completo: id+title+summary, count correcto, SIN body', async () => {
    // The handler returns the flat DATA (what the backend serializes as
    // the output the agent sees — NOT a {content, structuredContent} wrapper).
    const sc = (await listGuideTopics.handler({}, CTX)) as {
      topics: Array<{ id: string; title: string; summary: string; body?: unknown }>;
      count: number;
    };
    expect(sc.count).toBe(GUIDE_TOPICS.length);
    expect(sc.topics).toHaveLength(GUIDE_TOPICS.length);
    for (const entry of sc.topics) {
      expect(typeof entry.id).toBe('string');
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.summary.length).toBeGreaterThan(0);
      // the index must be cheap: it does NOT drag the body along
      expect(entry.body).toBeUndefined();
    }
    // index ids == content ids
    expect(sc.topics.map((t) => t.id).sort()).toEqual(GUIDE_TOPICS.map((t) => t.id).sort());
  });
});

describe('get-guide-section', () => {
  test('topic válido → body sustancial + metadata correcta', async () => {
    const sc = (await getGuideSection.handler({ topic: 'agents' }, CTX)) as {
      id: string;
      title: string;
      body: string;
      related: string[];
    };
    expect(sc.id).toBe('agents');
    expect(sc.body).toContain('Create Agent');
    expect(sc.body.length).toBeGreaterThan(100);
    expect(Array.isArray(sc.related)).toBe(true);
  });

  test('todos los topics del contenido son recuperables', async () => {
    for (const t of GUIDE_TOPICS) {
      const sc = (await getGuideSection.handler({ topic: t.id }, CTX)) as {
        id: string;
        body: string;
      };
      expect(sc.id).toBe(t.id);
      expect(sc.body).toBe(t.body);
    }
  });

  test('topic inválido → lanza error que LISTA los válidos (fail-loud)', async () => {
    await expect(getGuideSection.handler({ topic: 'does-not-exist' }, CTX)).rejects.toThrow(
      /Unknown guide topic.*agents/s,
    );
  });

  test('topic ausente → lanza error (required)', async () => {
    await expect(getGuideSection.handler({}, CTX)).rejects.toThrow(/required/);
  });
});

describe('-health-check', () => {
  test('ready con version y uptime, sin issues (contenido cargado)', async () => {
    const result = (await healthCheck.handler({}, CTX)) as {
      status: string;
      version?: string;
      uptime?: number;
      issues?: unknown[];
    };
    expect(result.status).toBe('ready');
    expect(result.version).toBe('1.1.0');
    expect(typeof result.uptime).toBe('number');
    expect(result.issues).toBeUndefined();
  });
});
