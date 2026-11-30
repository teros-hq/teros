/**
 * TodoAutoArchiveService — runs the auto-archive rule of the task tree
 * (docs/specs/tasks/20261126_unified-task-tree.md, UTT-REQ-23): once when
 * the backend starts and once a day while it runs. The rule itself lives with
 * the todo capability (`autoArchiveDoneTasks` in mca-actions/todo.ts), which
 * owns `todo_nodes`.
 *
 * Every instance runs it; a second run finds nothing to archive (each write
 * is guarded on the node not being archived yet).
 */

import type { Db } from 'mongodb';
// The capability registry before todo.ts (see todo-autoplay-service.ts).
import '../mca-actions';
import { autoArchiveDoneTasks } from '../mca-actions/todo';

/** How often the rule runs while the backend is up. @spec UTT-REQ-23 */
export const AUTO_ARCHIVE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** @spec UTT-REQ-23 */
export class TodoAutoArchiveService {
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: Db) {}

  /** One pass of the rule; never throws (a failed pass is logged and the next one retries). */
  async run(): Promise<number> {
    try {
      const { archived } = await autoArchiveDoneTasks(this.db);
      if (archived > 0) console.log(`[TodoAutoArchiveService] archived ${archived} finished task(s)`);
      return archived;
    } catch (err) {
      console.error('[TodoAutoArchiveService] auto-archive pass failed:', err);
      return 0;
    }
  }

  /** Run once now and then once a day. */
  start(): void {
    if (this.interval) return;
    void this.run();
    this.interval = setInterval(() => void this.run(), AUTO_ARCHIVE_INTERVAL_MS);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }
}
