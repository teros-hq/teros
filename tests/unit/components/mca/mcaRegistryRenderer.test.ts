/**
 * Structural invariant (lint-as-test): every dedicated MCA renderer must be
 * wired through its screen folder. An unregistered renderer falls to the
 * generic DefaultToolCallRenderer at runtime.
 *
 * This freezes the exact failure mode of incident d1145f92: a BoardRenderer
 * refactor overwrote the Core register() block, so 40 sub-renderers silently
 * fell to the default for three weeks in production.
 *
 * Source-based (reads the files, no React Native import → runs under bun).
 *
 * @spec MCASCR-REQ-1
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const MCA_DIR = resolve(__dirname, '../../../../packages/app/src/components/mca');
const RENDERERS_DIR = resolve(MCA_DIR, 'renderers');
const MANIFEST = resolve(MCA_DIR, 'mca-screen-manifest.generated.ts');

/** Scaffold/example. It is not a screen folder. */
const NOT_AN_MCA_RENDERER = new Set(['RendererTemplate.tsx']);

describe('McaRegistry renderer registration invariant (TER-448)', () => {
  it('[MCASCR-AC-1] every dedicated renderer is imported by a screen folder the manifest lists', () => {
    const manifest = readFileSync(MANIFEST, 'utf8');
    const importedByManifest = new Set(
      [...manifest.matchAll(/from '\.\/renderers\/([^']+)\/register'/g)].map((m) => m[1]),
    );
    expect(importedByManifest.size).toBeGreaterThan(25);
    expect(manifest).not.toMatch(/from '\.\/renderers'/);
    expect(manifest).not.toMatch(/RendererTemplate|\.render\.test|\.test'/);

    const registerSrc = new Map<string, string>();
    for (const dir of readdirSync(RENDERERS_DIR, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      try {
        registerSrc.set(dir.name, readFileSync(resolve(RENDERERS_DIR, dir.name, 'register.ts'), 'utf8'));
      } catch {
        // A folder without register.ts is not a screen.
      }
    }
    expect([...registerSrc.keys()].sort()).toEqual([...importedByManifest].sort());

    const unregistered: string[] = [];
    for (const file of readdirSync(RENDERERS_DIR)) {
      if (!file.endsWith('.tsx') || NOT_AN_MCA_RENDERER.has(file)) continue;
      const src = readFileSync(resolve(RENDERERS_DIR, file), 'utf8');
      const exported = src.match(
        /export\s+(?:const|function|class)\s+([A-Za-z0-9]+ToolCallRenderer)\b/,
      )?.[1];
      if (!exported) continue;
      const base = file.replace(/\.tsx$/, '');
      const imported = [...registerSrc.values()].some((text) => text.includes(`from '../${base}'`));
      if (!imported) unregistered.push(`${file}:${exported}`);
    }
    expect(unregistered).toEqual([]);
  });
});
