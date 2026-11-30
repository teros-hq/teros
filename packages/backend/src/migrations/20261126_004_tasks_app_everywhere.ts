import type { Db } from 'mongodb'
import { McaService } from '../services/mca-service.js'
import type { Migration } from './types.js'

/**
 * Every workspace has the Tasks app (`mca.teros.todo-list`) installed and
 * active (UTT-REQ-25). A workspace that lacks it gets it with the defaults of
 * a new install (McaService.ensureTasksApp, the same routine workspace
 * creation uses); an install that is not active is activated.
 *
 * A new migration rather than a step of 20261126_001: the three migrations of
 * 2026-11-26 have already run on the development server.
 *
 * Idempotent: a second run finds the app in every workspace and writes
 * nothing. No `down`: removing the app from workspaces is what UTT-REQ-25
 * forbids.
 *
 * @spec UTT-REQ-25
 */
const migration: Migration = {
  description: 'Install and activate the Tasks app (mca.teros.todo-list) in every workspace that lacks it (UTT-REQ-25).',

  async up(db: Db): Promise<void> {
    const mcaService = new McaService(db)
    const counts = { present: 0, activated: 0, installed: 0 }
    const workspaces = db.collection('workspaces').find({}, { projection: { _id: 0, workspaceId: 1 } })
    for await (const workspace of workspaces) {
      counts[await mcaService.ensureTasksApp(workspace.workspaceId as string)] += 1
    }
    console.log(
      `[Migration 20261126_004] Tasks app: installed in ${counts.installed} workspace(s), activated in ${counts.activated}, already there in ${counts.present}`,
    )
  },
}

export default migration
