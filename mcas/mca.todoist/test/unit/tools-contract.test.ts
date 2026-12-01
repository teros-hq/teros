import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const toolsJson = JSON.parse(readFileSync(resolve(import.meta.dir, '../../tools.json'), 'utf8')) as {
  tools: Array<{ name: string; annotations?: Record<string, unknown> }>;
};

describe('tools.json policy annotations', () => {
  it.each(['todoist_delete_task', 'todoist_delete_project'])('%s stays irreversible and not read-only', (name) => {
    const tool = toolsJson.tools.find((t) => t.name === name);
    expect(tool, `${name} missing from tools.json`).toBeDefined();
    expect(tool?.annotations?.irreversible).toBe(true);
    expect(tool?.annotations?.readOnlyHint).toBe(false);
  });
});
