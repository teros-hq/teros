/**
 * Migration: the three factory widgets of navbar v2 (Agents, Projects,
 * Conversations) are shown integrated — without a card, with a navbar v1
 * section header — in every workspace where they are still shown as widgets.
 * A factory widget an admin switched to a row stays a row. Running it twice
 * changes nothing.
 *
 * @spec NAV-REQ-25
 */
import type { Db } from 'mongodb'
import type { Migration } from './types.js'
import { COLLECTIONS } from '../db/collections.js'

/** The factory widgets of NAV-REQ-24, by window: Agents, Tasks on Projects, Conversations. */
const FACTORY_WIDGETS = [
  { 'window.type': 'agents' },
  { 'window.type': 'todo', 'window.props.view': 'projects' },
  { 'window.type': 'conversations' },
]

const migration: Migration = {
  description: 'Navbar v2: the factory Agents, Projects and Conversations widgets are shown integrated',

  async up(db: Db): Promise<void> {
    const result = await db.collection(COLLECTIONS.navbarPins).updateMany(
      { scope: 'workspace', factory: true, display: 'widget', $or: FACTORY_WIDGETS },
      { $set: { display: 'integrated', updatedAt: new Date().toISOString() } },
    )
    console.log(`[20261126_006] ${result.modifiedCount} factory widget pin(s) set to integrated`)
  },
}

export default migration
