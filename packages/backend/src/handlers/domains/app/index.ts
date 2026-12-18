/**
 * App domain — registers all app handlers with the router
 *
 * Actions:
 *   app.install                   → Install an MCA from the catalog
 *   app.uninstall                 → Uninstall an installed app
 *   app.rename                    → Rename an installed app
 *   app.set-scope                 → Change an app's scope (personal/shared, REQ-6)
 *   app.grant-access              → Grant an agent access to an app
 *   app.revoke-access             → Revoke an agent's access to an app
 *   app.list-agent-access         → List workspace agents + their access to an app
 *   app.get-auth-status           → Get OAuth/API-key auth status for an app
 *   app.configure-credentials     → Save API-key credentials for an app
 *   app.disconnect-auth           → Revoke OAuth credentials for an app
 *   app.list                      → List installed apps for the authenticated user
 *   app.list-catalog              → List available MCAs (filtered by user role)
 *   app.get-catalog-mca           → Full catalog detail for one MCA (pre-install)
 *   app.list-all-mcas             → List ALL MCAs with full data (admin)
 *   app.update-mca                → Update MCA availability settings (admin)
 *   app.get-mca-health            → Read the whole MCA tool-health fleet (admin)
 *   app.record-mca-health         → Batch upsert MCA tool-health results (admin)
 *   app.get-mca-tool-schemas      → Read per-tool inputSchema + requiresInput for an mcaId (admin)
 *   app.test-mca-tool          → Resolve mcaId→appId and run one tool (admin)
 *   app.get-mca-resolvability     → Report runnable vs not-installed for an mcaId (admin)
 *   app.execute-tool              → Execute a tool directly (no agent/LLM)
 *   app.list-tools                → List available tools for an app (via McaManager)
 *   app.get-tools                 → Get tools with permissions (from App.permissions)
 *   app.get-tool-details          → Read description + inputSchema for named tools of one app
 *   app.update-tool-permission    → Update a single tool's permission
 *   app.set-all-tool-permissions  → Set all tools to the same permission
 *   app.update-permissions        → Update all permissions (deprecated, kept for compat)
 *   app.tool-permission-response  → User response to a runtime permission request
 *   app.list-bindings             → What an Agent App requires of other apps, and the app bound to each
 *   app.set-binding               → Bind a requirement to one installation (strict)
 *   app.remove-binding            → Unbind a requirement
 *   app.form-response             → User response to an inline form (request-user-input)
 */

import type { Db } from 'mongodb'
import type { WsRouter } from '../../../ws-framework/WsRouter'
import type { McaOAuth } from '../../../auth/mca-oauth'
import type { McaManager } from '../../../services/mca-manager'
import type { WorkspaceService } from '../../../services/workspace-service'
import type { PubSubService } from '../../../services/pubsub-service'
import { McaService } from '../../../services/mca-service'

import { createInstallAppHandler } from './install'
import { createDependencyHandlers } from './dependencies'
import { createUninstallAppHandler } from './uninstall'
import { createRenameAppHandler } from './rename'
import { createSetScopeHandler } from './set-scope'
import { createGrantAccessHandler } from './grant-access'
import { createRevokeAccessHandler } from './revoke-access'
import { createListAgentAccessHandler } from './list-agent-access'
import { createGetAuthStatusHandler } from './get-auth-status'
import { createConfigureCredentialsHandler } from './configure-credentials'
import { createDisconnectAuthHandler } from './disconnect-auth'
import { createListAppsHandler } from './list'
import { createListEventTopicsHandler } from './list-event-topics'
import { createListCatalogHandler } from './list-catalog'
import { createGetCatalogMcaHandler } from './get-catalog-mca'
import { createListAllMcasHandler } from './list-all-mcas'
import { createUpdateMcaHandler } from './update-mca'
import { createExecuteToolHandler } from './execute-tool'
import { createBindingHandlers } from './bindings'
import { createGetUiHandler } from './get-ui'
import { createListUiWindowsHandler } from './list-ui-windows'
import { createListToolsHandler } from './list-tools'
import { createGetToolsHandler } from './get-tools'
import { createGetToolDetailsHandler } from './get-tool-details'
import { createUpdateToolPermissionHandler } from './update-tool-permission'
import { createSetAllToolPermissionsHandler } from './set-all-tool-permissions'
import { createUpdatePermissionsHandler } from './update-permissions'
import { createToolPermissionResponseHandler } from './tool-permission-response'
import { createFormResponseHandler, type HandleFormResponse } from './form-response'
import { createGetMcaHealthHandler } from './get-mca-health'
import { createRecordMcaHealthHandler } from './record-mca-health'
import { createGetMcaToolSchemasHandler } from './get-mca-tool-schemas'
import { createTestMcaToolHandler } from './test-mca-tool'
import { createGetMcaResolvabilityHandler } from './get-mca-resolvability'
import { createTodoSubscribeHandler } from './todo-subscribe'
import { createTodoUnsubscribeHandler } from './todo-unsubscribe'

export interface AppDomainDeps {
  db: Db
  mcaOAuth?: McaOAuth | null
  mcaManager?: McaManager | null
  workspaceService?: WorkspaceService | null
  pubSubService?: PubSubService | null
  handlePermissionResponse: (requestId: string, granted: boolean, userId: string) => Promise<void>
  /**
   * Resolve the pending permission requests of one app tool after its
   * permission was persisted ("Allow always" / "Deny always"). Optional so
   * callers without the runtime permission flow keep working.
   */
  applyPermissionToPendingRequests?: (
    appId: string,
    toolName: string,
    permission: 'allow' | 'forbid',
    userId: string,
  ) => Promise<number>
  /** Inline forms (request-user-input). Optional so callers without the form flow keep working. */
  handleFormResponse?: HandleFormResponse
  /** Pre-wired McaService instance (with onToolCacheInvalidate callback). If not provided, a bare instance is created. */
  mcaService?: McaService | null
}

export function register(router: WsRouter, deps: AppDomainDeps): void {
  const { db, mcaOAuth, mcaManager, workspaceService, pubSubService, handlePermissionResponse, applyPermissionToPendingRequests, handleFormResponse } = deps

  // Use the pre-wired McaService (with onToolCacheInvalidate) if provided,
  // otherwise fall back to a bare instance (no hot-reload on access changes).
  const mcaService = deps.mcaService ?? new McaService(db)
  const ws = workspaceService ?? undefined

  router.register('app.install', createInstallAppHandler(mcaService, pubSubService))
  router.register('app.uninstall', createUninstallAppHandler(mcaService, pubSubService))
  const dependencyHandlers = createDependencyHandlers(mcaService, ws)
  router.register('app.plan-install', dependencyHandlers.planInstall)
  router.register('app.list-dependents', dependencyHandlers.listDependents)
  router.register('app.rename', createRenameAppHandler(mcaService, pubSubService))
  router.register('app.set-scope', createSetScopeHandler(mcaService, pubSubService))
  router.register('app.grant-access', createGrantAccessHandler(mcaService))
  router.register('app.revoke-access', createRevokeAccessHandler(mcaService))
  router.register('app.list-agent-access', createListAgentAccessHandler(mcaService, db, ws))
  router.register('app.get-auth-status', createGetAuthStatusHandler(mcaService, mcaOAuth))
  router.register('app.configure-credentials', createConfigureCredentialsHandler(mcaService, mcaOAuth))
  router.register('app.disconnect-auth', createDisconnectAuthHandler(mcaService, mcaOAuth))
  router.register('app.list', createListAppsHandler(db, mcaService))
  router.register('app.list-event-topics', createListEventTopicsHandler(db, ws))
  router.register('app.list-catalog', createListCatalogHandler(mcaService, db))
  router.register('app.get-catalog-mca', createGetCatalogMcaHandler(mcaService, db))
  router.register('app.list-all-mcas', createListAllMcasHandler(mcaService, db))
  router.register('app.update-mca', createUpdateMcaHandler(mcaService, db))
  router.register('app.get-mca-health', createGetMcaHealthHandler(db))
  router.register('app.record-mca-health', createRecordMcaHealthHandler(db))
  router.register('app.get-mca-tool-schemas', createGetMcaToolSchemasHandler(mcaManager ?? null, db))
  router.register('app.test-mca-tool', createTestMcaToolHandler(mcaService, mcaManager ?? null, db, ws ?? null))
  router.register('app.get-mca-resolvability', createGetMcaResolvabilityHandler(mcaService, db, ws ?? null))
  router.register('app.execute-tool', createExecuteToolHandler(mcaService, mcaManager ?? null, ws, pubSubService, db))
  router.register('app.get-ui', createGetUiHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.list-ui-windows', createListUiWindowsHandler(db, mcaService, mcaManager ?? null, ws))
  const bindingHandlers = createBindingHandlers(db, mcaService, mcaManager ?? null, ws)
  router.register('app.list-bindings', bindingHandlers.list)
  router.register('app.set-binding', bindingHandlers.set)
  router.register('app.remove-binding', bindingHandlers.remove)
  router.register('app.list-tools', createListToolsHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.get-tools', createGetToolsHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.get-tool-details', createGetToolDetailsHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.update-tool-permission', createUpdateToolPermissionHandler(mcaService, mcaManager ?? null, ws, applyPermissionToPendingRequests))
  router.register('app.set-all-tool-permissions', createSetAllToolPermissionsHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.update-permissions', createUpdatePermissionsHandler(mcaService, mcaManager ?? null, ws))
  router.register('app.tool-permission-response', createToolPermissionResponseHandler(handlePermissionResponse))
  if (handleFormResponse) {
    router.register('app.form-response', createFormResponseHandler(handleFormResponse))
  }

  // Todo real-time subscriptions
  if (pubSubService) {
    router.register('todo.subscribe', createTodoSubscribeHandler(pubSubService))
    router.register('todo.unsubscribe', createTodoUnsubscribeHandler(pubSubService))
  }
}
