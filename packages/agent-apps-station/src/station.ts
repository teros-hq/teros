/**
 * The Teros Station: a `StationServer` of `@agentapps/station` with its
 * Secret Store and Data Store over the Teros database, and its Installations
 * and Workspaces read from Teros.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type AppEntry, StationServer } from '@agentapps/station';
import type { Db } from 'mongodb';
import type { StationConfig } from './config';
import { MCA_MOVES, mcaMoveOf, type McaMove } from '@teros/shared';
import { MCAS_DIR } from './apps/mca-app';
import { moveApp } from './apps/native-app';
import { TEROS_CORE_APP_ID, terosCoreApp } from './apps/teros-core';
import { refreshBeforeUnknownInstallation } from './fresh-installations';
import { applyToolCallTimeout } from './tool-call-timeout';
import { MongoBindingStore } from './mongo-binding-store';
import { MongoDataStore } from './mongo-data-store';
import { MongoPolicyStore } from './mongo-policy-store';
import { MongoSecretStore } from './mongo-secret-store';
import { TerosDirectory } from './teros-directory';
import { TerosHostKeys } from './teros-host-keys';

export interface TerosStation {
  server: StationServer;
  directory: TerosDirectory;
  secretStore: MongoSecretStore;
  policies: MongoPolicyStore;
  bindings: MongoBindingStore;
  dataStore: MongoDataStore;
}

/**
 * The moves the tree can serve: those whose MCA is in the MCAs directory. A
 * published tree drops the MCA directories of the private MCAs
 * (`publish.allowlist`), while the move table names every MCA; a missing one is
 * reported and skipped, so the Station starts with the MCAs the tree has.
 *
 * @spec AASTN-REQ-23
 */
export function movesWithMca(mcasDir = MCAS_DIR, moves: readonly McaMove[] = MCA_MOVES): McaMove[] {
  const missing: string[] = [];
  const served = moves.filter((move) => {
    if (existsSync(join(mcasDir, move.mcaId, 'manifest.json'))) return true;
    missing.push(move.mcaId);
    return false;
  });
  if (missing.length > 0) {
    console.warn(`[TerosStation] not serving ${missing.length} moved MCA(s) absent from ${mcasDir}: ${missing.join(', ')}`);
  }
  return served;
}

export const RELEASE_MOVES: readonly McaMove[] = ['mca.teros.datetime', 'mca.teros.guide'].map((id) => {
  const move = mcaMoveOf(id);
  if (!move) throw new Error(`${id} is not in the move table`);
  return move;
});

/**
 * Build the Teros Station. The Teros backend authenticates with the API key
 * of the settings, which operates the Station, and with the keys derived from
 * it per Teros workspace, as the delegating Host whose agents are Principals
 * with their own Policies (stored in the Teros database).
 *
 * @spec AASTN-REQ-1
 * @spec AASTN-REQ-4
 * @spec AASTN-REQ-5
 * @spec AASTN-REQ-6
 * @spec AASTN-REQ-11
 * @spec AASTN-REQ-12
 * @spec AASTN-REQ-13
 * @spec AASTN-REQ-17
 * @spec AASTN-REQ-18
 * @spec AASTN-REQ-19
 * @spec AASTN-REQ-22
 * @spec AASTN-REQ-23
 */
export async function createTerosStation(options: {
  config: StationConfig;
  db: Db;
  stationDb?: Db;
  /** The 32-byte Teros system encryption key. */
  encryptionKey: Buffer;
  /** The Apps this Station serves. */
  apps: AppEntry[];
  /** Overrides the MCAs directory (`MCAS_DIR`): the moves it does not have are skipped (AASTN-REQ-23). */
  mcasDir?: string;
  moves?: readonly McaMove[];
}): Promise<TerosStation> {
  const { config, db } = options;
  const mcasDir = options.mcasDir ?? MCAS_DIR;
  const own = options.stationDb ?? db;
  const secretStore = new MongoSecretStore(own, options.encryptionKey);
  await secretStore.ensureIndexes();

  const backend = { url: config.backendUrl, token: config.apiKey };
  const moves = options.moves ?? RELEASE_MOVES;
  const apps = [
    ...options.apps,
    terosCoreApp(backend, fetch, { move: moves.find((move) => move.appId === TEROS_CORE_APP_ID) }),
    // A replacement with tools of its own is that app (app.teros.core joins
    // mca.teros.core's tools), not a second entry with its id.
    // AASTN-REQ-22: a move the settings list as native is served from its agentapps package.
    // AASTN-REQ-23: a move whose MCA this tree does not carry is skipped, not fatal.
    ...(await Promise.all(
      movesWithMca(mcasDir, moves)
        .filter((move) => !move.ownTools)
        .map((move) => moveApp(move, config.nativeApps, { backend, mcasDir })),
    )),
  ];

  let server: StationServer | undefined;
  const declared = new Map(
    apps.map((app) => [app.id, app.manifest?.permissions as Record<string, unknown> | undefined]),
  );
  const directory = new TerosDirectory(
    db,
    config.homeWorkspaceId,
    () => server?.appIds ?? [],
    (appId) => declared.get(appId),
  );
  const dataStore = new MongoDataStore(db, {
    objectStoragePath: config.objectStoragePath,
    mountRoot: directory.mountRoot,
    ...(options.stationDb ? { stationDb: options.stationDb } : {}),
  });
  await dataStore.ensureIndexes();
  const policies = new MongoPolicyStore(own, config.stationId);
  await policies.ensureIndexes();
  const bindings = new MongoBindingStore(own, config.stationId);
  await bindings.ensureIndexes();

  server = new StationServer({
    stationId: config.stationId,
    workspaceId: config.homeWorkspaceId,
    publicUrl: config.publicUrl,
    port: config.port,
    host: config.host,
    token: config.apiKey,
    apiKeys: new TerosHostKeys(config.apiKey, directory.listWorkspaceIds, () => directory.refresh()),
    policies,
    secretStore,
    dataStore,
    apps,
    bindings,
    installations: directory.listInstallations,
    workspaces: directory.workspaces,
    // Runs before the Station lists Installations: read them from Teros then.
    discoverApps: async () => {
      await Promise.all([directory.refresh(), bindings.refresh()]);
      return [];
    },
  });
  // AASTN-REQ-19: the tool-call wait is a setting; a relay app waits the MCA's own limit.
  applyToolCallTimeout(server, config.toolCallTimeoutMs);
  // AASTN-REQ-4: an Installation Teros created a moment ago is read before its Session opens.
  refreshBeforeUnknownInstallation(
    server,
    (id) => server.appIds.includes(id) || directory.listInstallations().some((i) => i.installationId === id),
    () => directory.refresh(),
  );
  await Promise.all([directory.refresh(), bindings.refresh()]);
  return { server, directory, secretStore, policies, bindings, dataStore };
}
