/**
 * AASTN-REQ-23: the Station serves the MCAs the tree has. A move whose MCA
 * directory is absent (the private MCAs a published tree drops,
 * `publish.allowlist`) is logged and skipped, so the Station starts.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { MCA_MOVES, mcaMoveOf } from '@teros/shared';
import { MCAS_DIR } from './apps/mca-app';
import type { StationConfig } from './config';
import { createTerosStation, movesWithMca, type TerosStation } from './station';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const TOKEN = 'teros-missing-mca-key';
const HOME = 'work_home';
/** A `relay` move and a `handlers` move: neither is loaded when its MCA is absent. */
const MISSING = ['mca.teros.todo-list', 'mca.teros.guide'];
const IN_TREE = MCA_MOVES.filter((m) => existsSync(join(MCAS_DIR, m.mcaId, 'manifest.json')));

/** A MCAs directory that carries every MCA of the move table but `MISSING`. */
async function mcasDirWithout(root: string): Promise<string> {
  const mcasDir = join(root, 'mcas');
  await mkdir(mcasDir, { recursive: true });
  for (const move of IN_TREE) {
    if (MISSING.includes(move.mcaId)) continue;
    await symlink(join(MCAS_DIR, move.mcaId), join(mcasDir, move.mcaId), 'dir');
  }
  return mcasDir;
}

describe('AASTN-REQ-23 — the moves the tree can serve', () => {
  let root: string;
  let warn: ReturnType<typeof spyOn>;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'aastn-missing-mca-'));
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  afterEach(() => {
    warn?.mockRestore();
  });

  it('[AASTN-AC-43] the moves whose MCA directory is absent are left out, logged once, in one line', async () => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
    const served = movesWithMca(await mcasDirWithout(root), IN_TREE);

    expect(served.map((m) => m.mcaId)).toEqual(IN_TREE.map((m) => m.mcaId).filter((id) => !MISSING.includes(id)));
    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0][0] as string;
    expect(line).toContain('2 moved MCA(s)');
    for (const mcaId of MISSING) expect(line).toContain(mcaId);
  });

  it('[AASTN-AC-43] with every MCA present nothing is logged and every move is served', () => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
    expect(movesWithMca()).toEqual(IN_TREE);
    expect(warn).toHaveBeenCalledTimes(IN_TREE.length === MCA_MOVES.length ? 0 : 1);
  });
});

describe('AASTN-REQ-23 — through the real Station', () => {
  let client: MongoClient;
  let db: Db;
  let root: string;
  let station: TerosStation;

  beforeAll(async () => {
    client = new MongoClient(MONGODB_URI);
    await client.connect();
    db = client.db(`aastn_missing_mca_${Date.now()}_${randomBytes(4).toString('hex')}`);
    root = await mkdtemp(join(tmpdir(), 'aastn-missing-station-'));
    await db
      .collection('workspaces')
      .insertOne({ workspaceId: HOME, name: HOME, volumeId: 'vol_home' });
    await db.collection('volumes').insertOne({ volumeId: 'vol_home', hostPath: join(root, 'volumes', HOME) });
    const config: StationConfig = {
      stationId: 'stn_missing_mca_test',
      publicUrl: 'https://station.example.com',
      host: '127.0.0.1',
      port: 0,
      apiKey: TOKEN,
      homeWorkspaceId: HOME,
      objectStoragePath: join(root, 'objects'),
      backendUrl: 'http://127.0.0.1:9',
    };
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      station = await createTerosStation({
        moves: MCA_MOVES,
        config,
        db,
        encryptionKey: randomBytes(32),
        apps: [],
        mcasDir: await mcasDirWithout(root),
      });
    } finally {
      warn.mockRestore();
    }
    await station.server.start(0, '127.0.0.1');
  });

  afterAll(async () => {
    station?.directory.stop();
    await station?.server.stop();
    await db.dropDatabase();
    await client.close();
    await rm(root, { recursive: true, force: true });
  });

  it('[AASTN-AC-43] the Station starts and serves every move but the missing MCAs', () => {
    const ids = station.server.appIds;
    for (const move of IN_TREE.filter((m) => !MISSING.includes(m.mcaId) && !m.ownTools)) {
      expect(ids).toContain(move.appId);
    }
    for (const mcaId of MISSING) expect(ids).not.toContain(mcaMoveOf(mcaId)!.appId);
  });
});
