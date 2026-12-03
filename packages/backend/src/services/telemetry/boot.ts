/**
 * Wires community telemetry into the backend. On cloud nothing is created:
 * no service, no document, no timer.
 *
 * @spec TELEM-REQ-1
 */

import { readFileSync } from 'node:fs';
import { arch, cpus, platform, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCloudEdition } from '@teros/shared';
import type { Db } from 'mongodb';
import { resolveSelfHostedAutologin } from '../../auth/dev-autologin';
import { getSignInMethods } from '../../auth/sign-in-methods';
import { DEFAULT_QDRANT_URL, readMemorySettings } from '../../mca-actions/memory-settings';
import { MODEL_DEFINITIONS } from '../../models/definitions';
import type { SecretsManager } from '../../secrets/secrets-manager';
import { isEmailConfigured } from '../email-service';
import { voiceNotesState } from '../setup/feature-checks';
import { buildTelemetryReport } from './telemetry-report';
import { CommunityTelemetryService } from './telemetry-service';
import { TelemetryStore } from './telemetry-store';

const here = dirname(fileURLToPath(import.meta.url));
const processStartedAt = new Date();

/** Provider types that exist in the code but have no model definitions of their own. */
const PROVIDER_TYPES_WITHOUT_DEFINITIONS = ['openai-compatible', 'ollama', 'ollama-cloud'];

/**
 * The Teros version: the `version` of the workspace root package.json. The root is the package
 * named `teros`, or one with `workspaces` (Yarn). With pnpm the root has no `workspaces` field
 * and the images carry no pnpm-workspace.yaml, so the name is what identifies it.
 * @spec UPD-REQ-9
 */
export function readTerosVersion(from: string = here): string | null {
  let dir = resolve(from);
  for (let depth = 0; depth < 8; depth++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if ((pkg.workspaces || pkg.name === 'teros') && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+[\w.-]{0,20}$/.test(pkg.version)) {
        return pkg.version;
      }
    } catch {
      // no package.json at this level
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function qdrantVersion(url: string): Promise<string | null> {
  const res = await fetch(`${url.replace(/\/+$/, '')}/`, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) return null;
  const body = (await res.json()) as { version?: unknown };
  return typeof body.version === 'string' ? body.version : null;
}

let instance: CommunityTelemetryService | null = null;

export function getCommunityTelemetry(): CommunityTelemetryService | null {
  return instance;
}

export function bootCommunityTelemetry(
  db: Db,
  secretsManager: SecretsManager,
  isCloud: () => boolean = isCloudEdition,
): CommunityTelemetryService | null {
  if (isCloud()) return null;
  if (instance) return instance;

  const version = readTerosVersion();
  const knownProviderTypes = new Set<string>([
    ...MODEL_DEFINITIONS.map((m) => m.provider as string),
    ...PROVIDER_TYPES_WITHOUT_DEFINITIONS,
  ]);
  const catalogModelIds = new Set<string>(MODEL_DEFINITIONS.map((m) => m.modelId));

  instance = new CommunityTelemetryService({
    store: new TelemetryStore(db),
    buildReport: (doc, now) =>
      buildTelemetryReport({
        db,
        now,
        installId: doc.installId,
        installedAt: doc.createdAt ?? null,
        processStartedAt,
        starts: doc.starts ?? [],
        version,
        imageTag: process.env.TEROS_IMAGE_TAG?.trim() || null,
        platform: platform(),
        arch: arch(),
        cpuCount: cpus().length,
        memoryBytes: totalmem(),
        knownProviderTypes,
        catalogModelIds,
        email: () => isEmailConfigured(secretsManager),
        voice: () => voiceNotesState(secretsManager).ready,
        signIn: getSignInMethods,
        autologin: resolveSelfHostedAutologin().enabled,
        qdrantVersion: () =>
          qdrantVersion(readMemorySettings(secretsManager)?.qdrantUrl ?? process.env.QDRANT_URL ?? DEFAULT_QDRANT_URL),
      }),
  });
  void instance.start();
  return instance;
}
