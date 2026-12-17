/**
 * `app.teros.datetime` (AASTN-REQ-17): the MCA's tools, served by the app
 * under the same names. The MCA's own tests run against the app in
 * `datetime.mca-*.test.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATETIME_APP_ID } from './datetime';
import { callTool, entry, MCA_DIR, send } from './datetime.harness';

type Json = Record<string, any>;

describe('AASTN-REQ-17 — app.teros.datetime', () => {
  it('[AASTN-AC-30] lists the MCA tools under the same names, descriptions, schemas and read-only annotations', async () => {
    const mca = JSON.parse(readFileSync(join(MCA_DIR, 'tools.json'), 'utf8')).tools as Json[];
    const listed = (await send({ type: 'list_tools' })).tools as Json[];
    expect(entry.id).toBe(DATETIME_APP_ID);
    expect(listed.map((t) => t.name).sort()).toEqual(mca.map((t) => t.name).sort());
    for (const t of listed) {
      const m = mca.find((x) => x.name === t.name)!;
      expect(t.description).toBe(m.description);
      expect(t.parameters).toEqual(m.inputSchema);
      expect(t.annotations?.readOnlyHint).toBe(true);
    }
  });

  it('[AASTN-AC-30] get-current answers the text the MCA gives', async () => {
    const res = await callTool('get-current', { timezone: 'UTC' });
    expect(res.success).toBe(true);
    const body = JSON.parse(res.result as string);
    expect(body.timezone).toBe('UTC');
    expect(typeof body.iso).toBe('string');
  });

  it('[AASTN-AC-30] a bad argument is the tool error the MCA raises', async () => {
    const res = await callTool('get-current', { timezone: 'Not/AZone' });
    expect(res.success).toBe(false);
    expect(res.error.message).toContain('Invalid timezone "Not/AZone"');
  });
});
