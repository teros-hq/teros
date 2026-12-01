import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const RENDERERS_ROOT = resolve(
  __dirname,
  '../../../../packages/app/src/components/mca/renderers',
);

const IMPORTS_CARD =
  /import\s*\{[^}]*\bToolCallCard\b[^}]*\}\s*from\s*['"][^'"]*primitives['"]/;

const sources = readdirSync(RENDERERS_ROOT, { recursive: true })
  .map(String)
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ name: f.split('\\').join('/'), src: readFileSync(join(RENDERERS_ROOT, f), 'utf8') }));

const cardUsers = sources.filter((f) => IMPORTS_CARD.test(f.src));

describe('renderers that use ToolCallCard', () => {
  it('the scan sees the renderer tree', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(cardUsers.length).toBeGreaterThan(110);
  });

  it('none defines a local HeaderRow', () => {
    const offenders = cardUsers.filter((f) => /\bfunction\s+HeaderRow\s*\(/.test(f.src)).map((f) => f.name);
    expect(offenders).toEqual([]);
  });

  it('none imports ControlsBar directly', () => {
    const offenders = cardUsers
      .filter((f) => /import\s*\{[^}]*\bControlsBar\b[^}]*\}\s*from/.test(f.src))
      .map((f) => f.name);
    expect(offenders).toEqual([]);
  });
});
