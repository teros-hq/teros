/**
 * Named actions of one app. A new action is a module plus `register`.
 * The same table a todo action uses is the table an Agent App action will use.
 *
 * @spec APPCAP-REQ-4
 */

import type { Db } from 'mongodb';
import type { McaActionCtx } from '../mca-actions';

export type AppActionHandler = (
  ctx: McaActionCtx,
  db: Db,
  body: Record<string, unknown>,
) => Promise<unknown>;

export class AppActionRegistry {
  private readonly byName = new Map<string, AppActionHandler>();

  /** @spec APPCAP-REQ-4 */
  register(name: string, handler: AppActionHandler): void {
    if (this.byName.has(name)) {
      throw new Error(`App action "${name}" is already registered`);
    }
    this.byName.set(name, handler);
  }

  toRecord(): Record<string, AppActionHandler> {
    return Object.fromEntries(this.byName);
  }
}
