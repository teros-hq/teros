import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { generateProjectTree } from './tree-generator';

let cwd: string;
const file = async (path: string) => {
  await mkdir(dirname(join(cwd, path)), { recursive: true });
  await writeFile(join(cwd, path), '');
};

beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'tree-'));
  for (const path of ['b.txt', 'a.txt', 'src/index.ts', 'src/deep/x.ts', 'src/deep/y.ts', 'node_modules/z.js']) {
    await file(path);
  }
});
afterAll(() => rm(cwd, { recursive: true }));

describe('generateProjectTree', () => {
  it('shows the folders first and leaves out what is excluded', async () => {
    expect(await generateProjectTree({ cwd })).toBe(
      ['src/', '\tdeep/', '\t\tx.ts', '\t\ty.ts', '\tindex.ts', 'a.txt', 'b.txt'].join('\n'),
    );
  });

  it('stops at the limit and says how much it leaves out', async () => {
    expect(await generateProjectTree({ cwd, limit: 4 })).toBe(
      ['src/', '\tdeep/', '\t\t[2 truncated]', '\t[1 truncated]', 'a.txt', 'b.txt'].join('\n'),
    );
  });

  it('is empty for a folder that cannot be read', async () => {
    expect(await generateProjectTree({ cwd: join(cwd, 'nope') })).toBe('');
  });
});
