/**
 * Migration: the factory navbar pins of every workspace become a copy of
 * navbar v1 (NAV-REQ-24). One time, decided by Pablo on 2026-11-26: existing
 * factory pins are replaced whether or not they were edited; pins people
 * created stay, after the factory ones.
 *
 * @spec NAV-REQ-24
 */
import type { Db } from 'mongodb'
import type { Migration } from './types.js'
import { NavbarPinsService } from '../services/navbar-pins-service.js'

const migration: Migration = {
  description: 'Navbar v2: the factory pins of every workspace become a copy of navbar v1',

  async up(db: Db): Promise<void> {
    // The service only needs the db here; access checks are not involved.
    const service = new NavbarPinsService(db, null as never, null)
    const workspaces = await db
      .collection('workspaces')
      .find({ status: 'active' }, { projection: { workspaceId: 1 } })
      .toArray()
    let changed = 0
    for (const ws of workspaces) {
      if (await service.replaceFactoryPins(ws.workspaceId as string)) changed++
    }
    console.log(`[20261126_005] factory pins replaced in ${changed} of ${workspaces.length} workspace(s)`)
  },
}

export default migration
