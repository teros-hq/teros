/**
 * registry-sync invariant of mca.teros.guide (the TER-498/TER-503 pattern).
 *
 * The LLM reads tools.json, NOT the TS source (MCA-RUNBOOK criterion 3). This test
 * BITES: if tools.json falls out of sync with the code (a missing tool, a
 * description edited on only one side, the topics enum lagging behind), it fails.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TOOLS } from '../../src/tools/registry';

const ROOT = resolve(import.meta.dir, '../..');
const toolsJson = JSON.parse(readFileSync(`${ROOT}/tools.json`, 'utf8'));

describe('registry-sync — tools.json ↔ TOOLS', () => {
  it('mcaId correcto', () => {
    expect(toolsJson.mcaId).toBe('mca.teros.guide');
  });

  it('names 1:1', () => {
    const srcNames = TOOLS.map((t) => t.name).sort();
    // biome-ignore lint/suspicious/noExplicitAny: shape del tools.json
    const jsonNames = toolsJson.tools.map((t: any) => t.name).sort();
    expect(srcNames).toEqual(jsonNames);
    expect(srcNames).toContain('-health-check');
    expect(srcNames).toContain('list-guide-topics');
    expect(srcNames).toContain('search-guide');
    expect(srcNames).toContain('get-guide-section');
  });

  it.each(TOOLS.map((t) => [t.name] as const))(
    '%s: description e inputSchema EXACTOS',
    (name) => {
      const src = TOOLS.find((t) => t.name === name);
      // biome-ignore lint/suspicious/noExplicitAny: shape del tools.json
      const json = toolsJson.tools.find((t: any) => t.name === name);
      expect(json, `${name} ausente de tools.json`).toBeDefined();
      expect(json.description).toBe(src?.description);
      expect(json.inputSchema).toEqual(src?.inputSchema);
    },
  );
});
