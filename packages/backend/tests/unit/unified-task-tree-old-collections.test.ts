/**
 * Unified task tree — the tree is the only store of tasks
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-1, UTT-AC-1).
 *
 * UTT-AC-1 is the whole backend suite run with the old collections made
 * unreadable (tests/fixtures/old-collections-guard.preload.ts). This file
 * proves that guard bites — a read from backend code throws, a migration and a
 * test still read — and adds the static half: no source outside the
 * migrations names the old collections.
 *
 * Against a real MongoDB (MONGODB_URI, throwaway db).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type Db, MongoClient } from 'mongodb';
import { installOldCollectionsGuard, isForbiddenCaller, OLD_COLLECTIONS } from '../fixtures/old-collections-guard';

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = `teros_utt_old_collections_test_${Date.now()}`;
const SRC = resolve(import.meta.dir, '../../src');

let client: MongoClient;
let db: Db;

beforeAll(async () => {
  client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await client.connect();
  db = client.db(DB_NAME);
});

afterAll(async () => {
  await db.dropDatabase();
  await client.close();
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });
}

const frame = (file: string) => `Error\n    at fn (${file}:10:5)\n    at other (/x/y.ts:1:1)`;

describe('unified task tree — the old collections are read by nothing', () => {
  it('[UTT-AC-1] the guard refuses backend code and lets migrations and tests through', async () => {
    const root = resolve(import.meta.dir, '../../../..');
    expect(isForbiddenCaller(frame(`${root}/packages/backend/src/services/channel-manager.ts`))).toBe(true);
    expect(isForbiddenCaller(frame(`${root}/packages/backend/src/db/helpers.ts`))).toBe(true);
    expect(isForbiddenCaller(frame(`${root}/packages/backend/src/migrations/20261126_001_unified_task_tree.ts`))).toBe(false);
    expect(isForbiddenCaller(frame(`${root}/packages/backend/tests/unit/x.test.ts`))).toBe(false);

    installOldCollectionsGuard();
    // A test (this file) still reads and writes them.
    await db.collection('tasks').insertOne({ taskId: 'task_guard' });
    expect(await db.collection('tasks').countDocuments({})).toBe(1);
  });

  it('[UTT-AC-1] no backend source outside the migrations names an old collection', () => {
    const names = OLD_COLLECTIONS.join('|');
    const literal = new RegExp(`\\.collection(?:<[^>]*>)?\\(\\s*['"\`](?:${names})['"\`]`);
    const registry = /COLLECTIONS\.(?:tasks|boards|projects|agentProjectRelationships)\b/;
    const offenders: string[] = [];
    for (const path of sourceFiles(SRC)) {
      const rel = relative(SRC, path);
      if (rel.startsWith('migrations/')) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (literal.test(line) || registry.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });
});
