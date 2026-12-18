/**
 * The Apps the Teros Station serves.
 *
 * Each is an npm package of the agentapps catalog, a dependency of this
 * package, whose module exports the App's `factory` and ships its
 * `agentapp.json`. To serve another App: add its package as a dependency and
 * one line to `SERVED_APP_PACKAGES`.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import type { AppEntry } from '@agentapps/station';

const require = createRequire(import.meta.url);

/** The packages of the Apps this Station serves. @spec AASTN-REQ-10 */
export const SERVED_APP_PACKAGES = ['@agentapps/app.company-os'] as const;

/** @spec AASTN-REQ-10 */
export const FIXTURE_APPS_ENV = 'AGENT_APPS_STATION_FIXTURE_APPS';

interface AppManifest {
  id: string;
  version: string;
  name?: string;
  description?: string;
}

/** The Station's entry of one App package: its factory and its manifest. @spec AASTN-REQ-10 @spec AASTN-REQ-22 */
export async function appEntry(pkg: string): Promise<AppEntry> {
  const manifestPath = require.resolve(`${pkg}/agentapp.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as AppManifest &
    Record<string, unknown>;
  const mod = (await import(pkg)) as { factory?: AppEntry['factory'] };
  if (typeof mod.factory !== 'function') {
    throw new Error(`The Teros Station cannot serve ${pkg}: it exports no factory`);
  }
  return {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    factory: mod.factory,
    manifest,
    // The package root: the Station serves the App's ui/ from it (AAUI-REQ-1).
    sourcePath: dirname(manifestPath),
  };
}

/**
 * The entries of every App the Teros Station serves.
 *
 * @spec AASTN-REQ-10
 */
export async function servedApps(
  fixtures: string[] = (process.env[FIXTURE_APPS_ENV] ?? '').split(',').map((p) => p.trim()).filter(Boolean),
): Promise<AppEntry[]> {
  return Promise.all([...SERVED_APP_PACKAGES, ...fixtures].map(appEntry));
}
