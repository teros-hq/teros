import { describe, expect, it } from 'bun:test';
import toolsJson from '../../tools.json';
import en from '../../i18n/en.json';
import * as tools from '../../src/tools';

type Tool = { description: string; parameters: Record<string, unknown>; annotations?: Record<string, unknown>; handler: unknown };

async function sourceTools(): Promise<Tool[]> {
  const extra = (await import('../../src/tools/cloud').catch(() => ({}))) as { cloudTools?: Array<[string, Tool]> };
  const all = [...Object.values(tools), ...(extra.cloudTools ?? []).map(([, t]) => t)] as unknown[];
  return [...new Set(all)].filter((t): t is Tool => !!t && typeof (t as Tool).handler === 'function');
}

describe('tool catalog', () => {
  it('tools.json declares exactly the tools the source defines, with their description, schema and annotations', async () => {
    const source = await sourceTools();
    const declared = (toolsJson as { tools: Array<{ name: string; description: string; inputSchema: unknown; annotations: unknown }> }).tools;
    expect(declared.length).toBe(source.length);
    for (const entry of declared) {
      const match = source.find((t) => t.description === entry.description);
      expect(match, entry.name).toBeDefined();
      expect(match!.parameters).toEqual(entry.inputSchema as Record<string, unknown>);
      expect(match!.annotations ?? {}).toEqual(entry.annotations as Record<string, unknown>);
    }
  });

  it('i18n/en.json carries the same tools and descriptions as tools.json', () => {
    const declared = (toolsJson as { tools: Array<{ name: string; description: string }> }).tools;
    const localized = (en as { tools: Record<string, { name: string; description: string }> }).tools;
    expect(Object.keys(localized)).toEqual(declared.map((t) => t.name));
    for (const entry of declared) expect(localized[entry.name].description).toBe(entry.description);
  });
});
