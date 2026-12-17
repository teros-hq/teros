/**
 * Developer Mode keeps the host SDK (spec DEP-REQ-21): its compose overlay asks
 * the container agent to mount this source copy's packages/ into MCA
 * containers; the base compose, what a self-hoster runs, does not.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
type Compose = { services: Record<string, { environment?: Record<string, string> }> };
const compose = (file: string) => Bun.YAML.parse(readFileSync(resolve(root, file), 'utf8')) as Compose;

describe('MCA_HOST_SDK in compose', () => {
  it('[DEP-AC-36] the Developer Mode overlay sets MCA_HOST_SDK=1 on its container agent and the base compose does not', () => {
    expect(compose('docker-compose.dev.yml').services['container-agent'].environment?.MCA_HOST_SDK).toBe('1');
    expect(compose('docker-compose.yml').services['container-agent'].environment?.MCA_HOST_SDK).toBeUndefined();
    expect(readFileSync(resolve(root, 'docker-compose.yml'), 'utf8')).not.toContain('MCA_HOST_SDK');
  });
});
