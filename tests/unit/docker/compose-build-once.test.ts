import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
const compose = readFileSync(resolve(root, 'docker-compose.yml'), 'utf-8');
const smoke = readFileSync(resolve(root, 'docker/smoke-test.sh'), 'utf-8');

function services(): Map<string, string> {
  const body = compose.slice(compose.indexOf('\nservices:\n') + 1).split(/\n(?=[^\s#])/)[0];
  const out = new Map<string, string>();
  const parts = body.split(/\n(?=  [a-z][\w-]*:\n)/).slice(1);
  for (const part of parts) {
    const name = part.match(/^  ([a-z][\w-]*):/)?.[1];
    if (name) out.set(name, part);
  }
  return out;
}

describe('docker-compose.yml builds each image once', () => {
  it('no two services with a build section share an image', () => {
    const built = new Map<string, string>();
    for (const [name, block] of services()) {
      if (!/\n    build:/.test(block)) continue;
      const image = block.match(/\n    image: (\S+)/)?.[1] ?? `service ${name}`;
      expect(built.get(image)).toBeUndefined();
      built.set(image, name);
    }
    expect([...built.values()].sort()).toEqual(['backend', 'frontend']);
  });

  it('the container-agent runs the backend image without building it', () => {
    const all = services();
    const agent = all.get('container-agent') ?? '';
    const backendImage = (all.get('backend') ?? '').match(/\n    image: (\S+)/)?.[1];
    expect(backendImage).toBeDefined();
    expect(agent).toContain(`\n    image: ${backendImage}`);
    expect(agent).not.toMatch(/\n    build:/);
  });

  it('the smoke test builds backend and frontend only', () => {
    expect(smoke).toContain('docker compose build --quiet backend frontend\n');
    expect(smoke).not.toMatch(/compose build[^\n]*container-agent/);
  });
});

describe('docker-compose.yml hands the installer auto-login answer to the backend', () => {
  it('[ALOGIN-AC-6] the backend gets TEROS_AUTOLOGIN and TEROS_AUTOLOGIN_USER from .env, empty when unset', () => {
    const backend = services().get('backend') ?? '';
    expect(backend).toContain('TEROS_AUTOLOGIN: ${TEROS_AUTOLOGIN:-}');
    expect(backend).toContain('TEROS_AUTOLOGIN_USER: ${TEROS_AUTOLOGIN_USER:-}');
  });
});
