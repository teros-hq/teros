/**
 * The Teros Station process (`teros-agent-apps-station` in pm2).
 *
 * Reads its settings from the environment (and the repo-root `.env`, like the
 * container agent; a variable already set wins), the Teros system encryption key
 * (and, when `MONGODB_URI` is not set, the database) from `.secrets/system/`
 * as the backend does, and starts the Station. Anything missing stops it.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { MongoClient } from 'mongodb';
import { MCA_MOVES, STATION_TOKEN_ENV, stationToken } from '@teros/shared';
import { readStationConfig, STATION_DATABASE_ENV } from './config';
import { servedApps } from './served-apps';
import { createTerosStation } from './station';

/** How often the Station reads installations and workspaces from Teros again (AASTN-REQ-4). */
const DIRECTORY_REFRESH_MS = 5_000;

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SECRETS_PATH = join(REPO_ROOT, '.secrets');

loadDotenv({ path: join(REPO_ROOT, '.env'), quiet: true });

function systemSecret(name: string): Record<string, string> | undefined {
  const path = join(SECRETS_PATH, 'system', `${name}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
}

function encryptionKey(): Buffer {
  const masterKey = systemSecret('encryption')?.masterKey;
  const key = masterKey ? Buffer.from(masterKey, 'hex') : Buffer.alloc(0);
  if (key.length !== 32) {
    throw new Error(
      `The Teros Station cannot start: no 32-byte masterKey in ${join(SECRETS_PATH, 'system', 'encryption.json')}`,
    );
  }
  return key;
}

function database(env: NodeJS.ProcessEnv): { uri: string; name: string } {
  const secret = systemSecret('database');
  const uri = env.MONGODB_URI || secret?.uri;
  const name = env.MONGODB_DATABASE || secret?.database;
  if (!uri || !name) {
    throw new Error(
      'The Teros Station cannot start: no database (MONGODB_URI and MONGODB_DATABASE, or .secrets/system/database.json)',
    );
  }
  return { uri, name };
}

async function canWrite(client: MongoClient, dbName: string): Promise<void> {
  try {
    await client
      .db(dbName)
      .collection<{ _id: string; at: Date }>('agent_apps_preflight')
      .updateOne({ _id: 'station' }, { $set: { at: new Date() } }, { upsert: true });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `The Teros Station cannot write its database "${dbName}" (${reason}). Give the Mongo user readWrite on it: run scripts/security/mongo-create-users.sh in the Teros folder`,
    );
  }
}

/** @spec AASTN-REQ-1 */
async function main(): Promise<void> {
  const config = readStationConfig({
    ...process.env,
    [STATION_TOKEN_ENV]: stationToken(process.env, systemSecret('encryption')?.masterKey),
  });
  const key = encryptionKey();
  const { uri, name } = database(process.env);

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  if (config.stationDatabase === name) {
    throw new Error(
      `The Teros Station cannot start: ${STATION_DATABASE_ENV}=${name} is the Teros database; name another one or leave it unset`,
    );
  }
  await canWrite(client, config.stationDatabase ?? name);
  const station = await createTerosStation({
    config,
    db: client.db(name),
    ...(config.stationDatabase ? { stationDb: client.db(config.stationDatabase) } : {}),
    encryptionKey: key,
    apps: await servedApps(),
  });
  const info = await station.server.start(config.port, config.host);
  station.directory.start(DIRECTORY_REFRESH_MS);
  // Bindings written straight to the database reach the Station on this beat.
  const bindingsTimer = setInterval(() => {
    station.bindings.refresh().catch((err) => {
      console.error('[TerosStation] reading Bindings from Teros failed:', err);
    });
  }, DIRECTORY_REFRESH_MS);
  bindingsTimer.unref?.();
  console.log(
    `[TerosStation] ${config.stationId} listening on ${info.url}, public at ${config.publicUrl}`,
  );
  if (config.nativeApps) {
    // AASTN-REQ-22: which replacements run the native agentapps package.
    const native = MCA_MOVES.filter((move) => config.nativeApps?.includes(move.mcaId));
    console.log(`[TerosStation] native apps: ${native.map((m) => `${m.appId} from ${m.native}`).join(', ')}`);
  }

  const shutdown = async (signal: string) => {
    console.log(`[TerosStation] ${signal}: stopping`);
    station.directory.stop();
    clearInterval(bindingsTimer);
    await station.bindings.flush();
    await station.server.stop();
    await client.close();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
