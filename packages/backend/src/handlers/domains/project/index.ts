/**
 * project domain
 *
 * Actions:
 *   project.set-channel-project → Associate/disassociate a channel with a project node
 *
 * Projects are project nodes of the Tasks tree and are created, read, updated
 * and archived through the tree (UTT-REQ-1, UTT-REQ-2); the project.create /
 * list / get / update / delete actions over the old `projects` collection are
 * gone.
 */
import type { Db } from 'mongodb'
import type { WsRouter } from '../../../ws-framework/WsRouter'
import { createSetChannelProjectHandler } from './set-channel-project'

export interface ProjectDomainDeps {
  db: Db
}

export function register(router: WsRouter, deps: ProjectDomainDeps): void {
  router.register('project.set-channel-project', createSetChannelProjectHandler(deps.db))
}
