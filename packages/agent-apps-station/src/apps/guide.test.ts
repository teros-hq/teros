/**
 * `app.teros.guide` (AASTN-REQ-18, `handlers` mode): the MCA's tools, served
 * by the app under the same names. The MCA's own tool tests run against the
 * app in `guide.mca-*.test.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcaMoveOf, reportedMcaId } from '@teros/shared';
import { callTool, entry, GUIDE_APP_ID, GUIDE_MCA_ID, MCA_DIR, send } from './guide.harness';

type Json = Record<string, any>;

describe('AASTN-REQ-18 — app.teros.guide', () => {
  it('[AASTN-AC-32] is a handlers line of the table and reports the MCA id', () => {
    expect(mcaMoveOf(GUIDE_MCA_ID)).toEqual({
      mcaId: GUIDE_MCA_ID,
      appId: GUIDE_APP_ID,
      mode: 'handlers',
      handlers: 'mca.teros.guide/src/tools/index.ts',
      native: '@agentapps/app.teros.guide',
    });
    expect(reportedMcaId(GUIDE_APP_ID)).toBe(GUIDE_MCA_ID);
  });

  it('[AASTN-AC-32] lists the MCA tools.json: names, descriptions, schemas and annotations', async () => {
    const mca = JSON.parse(readFileSync(join(MCA_DIR, 'tools.json'), 'utf8')).tools as Json[];
    const listed = (await send({ type: 'list_tools' })).tools as Json[];
    expect(entry.id).toBe(GUIDE_APP_ID);
    expect(listed.map((t) => t.name)).toEqual(mca.map((t) => t.name));
    for (const t of listed) {
      const m = mca.find((x) => x.name === t.name)!;
      expect(t.description).toBe(m.description);
      expect(t.parameters).toEqual(m.inputSchema);
      expect(t.annotations).toEqual(m.annotations);
    }
  });

  it('[AASTN-AC-33] answers the text the kernel makes of the MCA handler result', async () => {
    const { TOOL_REGISTRY } = (await import('mca.teros.guide/src/tools')) as {
      TOOL_REGISTRY: Array<{ name: string; tool: { handler: (a: Json, c: never) => Promise<unknown> } }>;
    };
    const own = TOOL_REGISTRY.find((t) => t.name === 'get-guide-section')!.tool;
    const res = await callTool('get-guide-section', { topic: 'agents' });
    expect(res.success).toBe(true);
    expect(res.result).toBe(JSON.stringify(await own.handler({ topic: 'agents' }, {} as never), null, 2));
  });

  it('[AASTN-AC-33] an unknown topic is the tool error the MCA raises', async () => {
    const res = await callTool('get-guide-section', { topic: 'does-not-exist' });
    expect(res.success).toBe(false);
    expect(res.error.message).toContain('Unknown guide topic');
  });
});
