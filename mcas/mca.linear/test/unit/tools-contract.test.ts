import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

const tools = JSON.parse(readFileSync(new URL('../../tools.json', import.meta.url), 'utf8')).tools as Array<{
  name: string;
  annotations?: Record<string, unknown>;
}>;

it('linear-delete-project is irreversible, so grouped "Allow all" never covers it', () => {
  expect(tools.find((t) => t.name === 'linear-delete-project')?.annotations?.irreversible).toBe(true);
});
