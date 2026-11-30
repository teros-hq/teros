/**
 * The check of UTT-AC-1: after the migration, the backend suite passes with the
 * old board collections made unreadable.
 *
 * `installOldCollectionsGuard()` patches `Db.prototype.collection` so that
 * asking for `tasks`, `boards`, `projects` or `agent_project_relationships`
 * from backend code (anything under packages/backend/src) throws. Two callers
 * stay allowed: the migrations (src/migrations, which legitimately read the old
 * collections, UTT-REQ-22) and the tests themselves (they seed the old data the
 * migration tests migrate).
 *
 * Run the suite with it:
 *   MONGODB_URI=… bun test --preload ./tests/fixtures/old-collections-guard.preload.ts tests/unit
 *
 * @spec UTT-REQ-1
 */
import { Db } from 'mongodb';

export const OLD_COLLECTIONS = ['tasks', 'boards', 'projects', 'agent_project_relationships'] as const;

const SRC_MARKER = '/packages/backend/src/';
const MIGRATIONS_MARKER = '/packages/backend/src/migrations/';

/** File paths of a stack, innermost first, without the guard and node_modules frames. */
function callerFiles(stack: string): string[] {
  return stack
    .split('\n')
    .slice(1)
    .map((line) => {
      const m = /\(?((?:\/|[A-Za-z]:\\)[^():]+)(?::\d+){1,2}\)?\s*$/.exec(line.trim());
      return m ? m[1].replace(/\\/g, '/') : '';
    })
    .filter((file) => file !== '' && !file.includes('/node_modules/') && !file.endsWith('old-collections-guard.ts'));
}

/**
 * Whether a call with this stack comes from backend code that must not touch
 * the old collections: its nearest caller is under src and not a migration.
 */
export function isForbiddenCaller(stack: string): boolean {
  const nearest = callerFiles(stack)[0];
  if (!nearest) return false;
  return nearest.includes(SRC_MARKER) && !nearest.includes(MIGRATIONS_MARKER);
}

let installed = false;

export function installOldCollectionsGuard(): void {
  if (installed) return;
  installed = true;
  const original = Db.prototype.collection;
  Db.prototype.collection = function guardedCollection(this: Db, name: string, ...rest: unknown[]) {
    if ((OLD_COLLECTIONS as readonly string[]).includes(name)) {
      const stack = new Error().stack ?? '';
      if (isForbiddenCaller(stack)) {
        throw new Error(`UTT-REQ-1: backend code read the old collection "${name}"\n${stack}`);
      }
    }
    return (original as (...args: unknown[]) => unknown).call(this, name, ...rest);
  } as typeof Db.prototype.collection;
}
