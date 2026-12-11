import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..');

describe('gen-mca-union-deps', () => {
  it('pins the Playwright client of the browser image to the version of its base image browsers', () => {
    execFileSync('node', ['scripts/gen-mca-union-deps.mjs'], { cwd: ROOT, stdio: 'pipe' });
    const dockerfile = readFileSync(join(ROOT, 'mcas/mca.teros.browser/docker/Dockerfile'), 'utf8');
    const bases = [...dockerfile.matchAll(/^FROM mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-/gm)].map((m) => m[1]);
    expect(bases.length).toBe(2);
    expect(bases[1]).toBe(bases[0]);
    const deps = JSON.parse(readFileSync(join(ROOT, 'mcas/mca.teros.browser/docker/deps.generated.json'), 'utf8')).dependencies;
    expect(deps.playwright).toBe(bases[0]);
    expect(deps['playwright-core']).toBe(bases[0]);
    const generic = JSON.parse(readFileSync(join(ROOT, 'docker/images/mca-runtime/deps.generated.json'), 'utf8')).dependencies;
    expect(generic.playwright).toBeUndefined();
    expect(generic['playwright-core']).toBeUndefined();
  });
});
