/**
 * AppApi — Typed client for the app domain
 *
 * Replaces the raw legacy patterns in TerosClient for all app-related
 * operations. Uses the WsFramework request/response protocol via WsTransport.
 */

import type { Transport } from './transport/types'
import type { McaToolAnnotations, ToolTestStatus } from '@teros/shared'
// Needed in scope for the method signature below; `export ... from` only re-exports.
import type { ToolDetailsResponse } from '../types/tool-details'

// ============================================================================
// Shared types
// ============================================================================

export interface PlannedDependency {
  mcaId: string
  name: string
  reason?: string
  requiredBy: string
  appId?: string
  optional?: boolean
  action: 'install' | 'present' | 'skip'
  skipReason?: string
}

export interface AppData {
  appId: string
  name: string
  mcaId: string
  mcpName?: string
  description: string
  icon?: string
  color?: string
  category: string
  status: string
  context?: string
}

export interface AppAuthInfo {
  status: 'ready' | 'needs_user_auth' | 'needs_config' | 'error'
  // Runtime values from the backend: OAuth-family MCAs report `oauth2` (and
  // GitHub uses `github-app`); only true API-key MCAs report `apikey`.
  authType: 'none' | 'oauth' | 'oauth2' | 'apikey' | 'github-app'
  authUrl?: string
  message?: string
}

export interface McaData {
  mcaId: string
  name: string
  description: string
  icon?: string
  color?: string
  category: string
  tools: string[]
  status?: string
  // Catalog presentation (TER-524) — light fields the card uses.
  tagline?: string
  image?: string
  verified?: boolean
  version?: string
  availability: {
    enabled: boolean
    multi: boolean
    system: boolean
    hidden: boolean
    role: string
  }
  systemSecrets?: string[]
  userSecrets?: string[]
  auth?: unknown
}

/**
 * Rich catalog detail for the pre-install detail view (app.get-catalog-mca).
 * Nullable fields mirror the backend, which returns `null` when the manifest
 * omits an optional field — the renderer hides the section when absent.
 */
export interface CatalogMcaDetail {
  mcaId: string
  name: string
  description: string
  tagline: string | null
  version: string | null
  author: { name: string; email?: string; url?: string } | null
  homepage: string | null
  category: string
  icon: string | null
  image: string | null
  color: string | null
  backgroundImage: string | null
  screenshots: string[]
  changelog: Array<{ version: string; date: string; notes: string }>
  keywords: string[]
  verified: boolean
  /** Catalog app ids this app needs in its workspace, installed with it (APPDEP-REQ-1) */
  dependencies: string[]
  tools: string[]
  toolsDetailed: Array<{ name: string; description: string; group?: string }>
  /** Brand colours extracted from the icon (TER-538) for the hero gradient. */
  accentColors: string[]

  /** MCA-level translations keyed by locale code (en, es, ko, …) */
  i18n?: Record<string, {
    name?: string
    description?: string
    tagline?: string
    changelog?: Array<{ notes: string }>
    tools?: Record<string, {
      name?: string
      description?: string
      params?: Record<string, string>
    }>
  }>
  permissions: Array<{ type: string; label: string; detail: string }>
  authType: string
  availability: {
    enabled: boolean
    multi: boolean
    system: boolean
    hidden: boolean
    role: string
  }
}

export interface ToolPermissionSummary {
  allow: number
  ask: number
  forbid: number
  total: number
}

/** A workspace agent and whether it currently has access to a given app. */
export interface AgentAccess {
  agentId: string
  name: string
  role?: string
  avatarUrl?: string
  hasAccess: boolean
}

export type ToolPermission = 'allow' | 'ask' | 'forbid'

export interface AppToolData {
  name: string
  permission: ToolPermission
  /**
   * Informational manifest flag (`readOnlyHint`): the tool only reads state.
   * Drives the "solo lectura" badge. The permission field alone decides
   * whether it asks — permissions are seeded explicitly at install time.
   */
  readOnly?: boolean
  /**
   * Confirmation-locked by the manifest (`annotations.alwaysAsk`): the runtime
   * clamps this tool to `ask` regardless of configuration. Drives the
   * "siempre pregunta" badge and blocks selecting `allow` in the toggle.
   */
  alwaysAsk?: boolean
}

export interface AppToolsResponse {
  appId: string
  appName: string
  mcaName: string
  defaultPermission: ToolPermission
  tools: AppToolData[]
  summary: ToolPermissionSummary
}

export interface ToolData {
  name: string
  fullName: string
  description: string
  inputSchema: unknown
  /** MCP annotations, when the tool declares them: an Agent App UI's policy reads them (AAUI-REQ-5). */
  annotations?: Record<string, unknown>
  /** Who may call it, served only in an app UI's own list. @spec AAUI-REQ-3 */
  visibility?: ("model" | "app")[]
}

export interface ToolsListResponse {
  requestId?: string
  appId: string
  appName?: string
  status: string
  error?: string
  tools: ToolData[]
}

export interface ToolResult {
  requestId?: string
  appId: string
  tool: string
  success: boolean
  result: unknown
  mcaId?: string
  /** The tool's typed result, for an Agent App UI (AAUI-REQ-3). */
  structuredContent?: unknown
  /** The text the model gets, when the tool returned `structuredContent` too (AAUI-REQ-3). */
  content?: string
}

/** Who made a tool call: an Agent App UI sends `{ kind: 'ui' }` (AAUI-REQ-3). */
export interface ToolCallOrigin {
  kind: "ui"
  mount?: string
  component?: string
}

/** An installation that can fulfil, or is bound to, a requirement. */
export interface AppBindingTarget {
  appId: string
  name: string
  mcaId: string
}

/** One requirement of an Agent App and the installation bound to it (AASTN-REQ-15). */
export interface AppRequirementView {
  name: string
  tools: string[]
  optional: boolean
  suggest?: string
  suggestName?: string
  binding: {
    targetAppId: string
    target: AppBindingTarget | null
    problem:
      | 'target_missing'
      | 'target_other_workspace'
      | 'target_not_served'
      | 'target_lacks_tools'
      | null
  } | null
  candidates: AppBindingTarget[]
}

/** An Agent App's UI as its Station serves it (AAUI-REQ-1). */
export interface AppUiResponse {
  appId: string
  mcaId: string
  name: string
  /** The workspace the app is installed in. */
  workspaceId: string
  /** The manifest's `ui` section (agentapps IFACE), or null when the app has none. */
  ui: AppUiManifest | null
  /** Files by path relative to `ui/`: `integrity.json` and the web entry. */
  files: Record<string, string>
  /** The app's icon, a plain SVG as a data URI, or null (AAUI-REQ-8). */
  icon?: string | null
}

export interface AppUiManifest {
  kit: string
  bridge: number[]
  integrity: string
  artifacts: { web?: { path: string; entry: string } }
  csp?: { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[] }
  windows?: Array<{
    name: string
    title: string
    description?: string
    icon?: string
    launcher?: boolean
  }>
  elements?: Array<{ name: string; description?: string }>
  /** Elements bound to tools: drawn inline on the tool's card in the chat (AAUI-REQ-7). */
  renderers?: Array<{ name: string; element: string; tools: string[] }>
}

/** A window an Agent App puts in the Launcher (AAUI-REQ-2). */
export interface LauncherUiWindow {
  appId: string
  appName: string
  window: string
  title: string
  description?: string
  icon?: string
}

// ============================================================================
// MCA live-test / health wire shapes (Phase 8)
// ============================================================================

/** Result of an admin live tool run (app.test-mca-tool). */
export interface McaTestResult {
  mcaId: string
  tool: string
  appId: string
  success: boolean
  result: unknown
  /**
   * The tool's returned error text when `success` is false — the message
   * previously trapped inside `result` (the backend forwards a failed tool's
   * error via `result.isError`, never throwing; D-06). Undefined on success.
   */
  error?: string
}

/** Whether an MCA's tools can be run right now (app.get-mca-resolvability). */
export interface McaResolvability {
  runnable: boolean
  reason?: string
  appId?: string
}

/** A single tool's static input schema + whether it needs input (app.get-mca-tool-schemas). */
export interface McaToolSchema {
  tool: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
  }
  requiresInput: boolean
  /**
   * The manifest-declared MCP hints (readOnlyHint / destructiveHint / irreversible),
   * when present. Classifies the tool for the read-only-first whole-MCA run order.
   * Absent when the manifest declares no annotations — the tool then classifies as
   * destructive (annotations are explicit-only; the name heuristic was removed).
   */
  annotations?: McaToolAnnotations
}

/** A persisted tool-health record (app.get-mca-health). */
export interface McaHealthRecord {
  mcaId: string
  tool: string
  status: ToolTestStatus
  /** ISO timestamp; omitted by the read for a malformed row missing its Date. */
  testedAt?: string
  error?: string
}

/** Outcome of a health batch write (app.record-mca-health). */
export interface McaHealthWriteResult {
  recorded: number
}

/**
 * Static metadata for one tool, used by the permission-approval detail UI.
 * Declared once in types/tool-details.ts and re-exported here so callers can keep
 * importing it from the domain API they use.
 */
export type {
  ToolAnnotations,
  ToolDetail,
  ToolDetailsResponse,
  ToolParameters,
} from '../types/tool-details'

// ============================================================================
// AppApi
// ============================================================================

export class AppApi {
  constructor(private readonly transport: Transport) {}

  // --------------------------------------------------------------------------
  // App lifecycle
  // --------------------------------------------------------------------------

  /** List installed apps for the current user (own + system) */
  listApps(): Promise<{ apps: AppData[] }> {
    return this.transport.request('app.list', {})
  }

  /** Install an MCA from the catalog */
  installApp(mcaId: string, name?: string): Promise<{ app: AppData }> {
    return this.transport.request('app.install', { mcaId, ...(name ? { name } : {}) })
  }

  /** Uninstall an installed app; `force` removes it even when other apps need it (APPDEP-REQ-5) */
  uninstallApp(appId: string, opts: { force?: boolean } = {}): Promise<{ appId: string }> {
    return this.transport.request('app.uninstall', { appId, ...(opts.force ? { force: true } : {}) })
  }

  /** What installing an app would install with it, and why (APPDEP-REQ-3) */
  planInstall(mcaId: string, workspaceId?: string): Promise<{ dependencies: PlannedDependency[] }> {
    return this.transport.request('app.plan-install', { mcaId, ...(workspaceId ? { workspaceId } : {}) })
  }

  /** The installed apps that need this one (APPDEP-REQ-5) */
  listDependents(appId: string): Promise<{ dependents: Array<{ appId: string; name: string; mcaId: string }> }> {
    return this.transport.request('app.list-dependents', { appId })
  }

  /** Rename an installed app */
  renameApp(appId: string, name: string): Promise<{ appId: string; name: string }> {
    return this.transport.request('app.rename', { appId, name })
  }

  /**
   * Save an installed app's instructions, which reach the agents that have it.
   * The name is not sent, so it stays as it is.
   * @spec AINS-REQ-1
   */
  updateAppInstructions(appId: string, context: string): Promise<{ appId: string; context: string }> {
    return this.transport.request('app.rename', { appId, context })
  }

  /**
   * Change an app's scope between 'personal' and 'shared' (REQ-6).
   * Personal apps are blocked in shared conversations and use per-user credentials.
   * Shared apps use workspace-level credentials and work in all conversations.
   */
  setScope(
    appId: string,
    scope: 'personal' | 'shared',
  ): Promise<{ appId: string; scope: 'personal' | 'shared' }> {
    return this.transport.request('app.set-scope', { appId, scope })
  }

  // --------------------------------------------------------------------------
  // Access control
  // --------------------------------------------------------------------------

  /** Grant an agent access to an app */
  grantAccess(
    agentId: string,
    appId: string,
  ): Promise<{ agentId: string; appId: string; success: boolean }> {
    return this.transport.request('app.grant-access', { agentId, appId })
  }

  /** Revoke an agent's access to an app */
  revokeAccess(
    agentId: string,
    appId: string,
  ): Promise<{ agentId: string; appId: string; success: boolean }> {
    return this.transport.request('app.revoke-access', { agentId, appId })
  }

  /** List the workspace's agents and whether each has access to this app */
  listAgentAccess(appId: string): Promise<{ appId: string; agents: AgentAccess[] }> {
    return this.transport.request('app.list-agent-access', { appId })
  }

  // --------------------------------------------------------------------------
  // Auth
  // --------------------------------------------------------------------------

  /** Get OAuth/API-key auth status for an app */
  getAuthStatus(appId: string): Promise<{ appId: string; auth: AppAuthInfo }> {
    return this.transport.request('app.get-auth-status', { appId })
  }

  /** Save API-key credentials for an app */
  configureCredentials(
    appId: string,
    credentials: Record<string, string>,
  ): Promise<{ appId: string; success: boolean; auth: AppAuthInfo }> {
    return this.transport.request('app.configure-credentials', { appId, credentials })
  }

  /** Revoke OAuth credentials for an app */
  disconnectAuth(
    appId: string,
  ): Promise<{ appId: string; success: boolean; auth: AppAuthInfo }> {
    return this.transport.request('app.disconnect-auth', { appId })
  }

  // --------------------------------------------------------------------------
  // Catalog
  // --------------------------------------------------------------------------

  /** List available MCAs in the catalog (filtered by user role) */
  listCatalog(): Promise<{ catalog: McaData[] }> {
    return this.transport.request('app.list-catalog', {})
  }

  /** Full catalog detail for a single MCA (pre-install detail view) */
  getCatalogMca(mcaId: string): Promise<{ mca: CatalogMcaDetail }> {
    return this.transport.request('app.get-catalog-mca', { mcaId })
  }

  /** List ALL MCAs with full data (admin) */
  listAllMcas(): Promise<{ mcas: McaData[] }> {
    return this.transport.request('app.list-all-mcas', {})
  }

  /** Update MCA availability settings (admin) */
  updateMca(
    mcpId: string,
    updates: Record<string, unknown>,
  ): Promise<{ mca: McaData }> {
    return this.transport.request('app.update-mca', { mcpId, updates })
  }

  // --------------------------------------------------------------------------
  // Tool execution
  // --------------------------------------------------------------------------

  /** Execute a tool directly (without agent/LLM) */
  executeTool(
    appId: string,
    tool: string,
    input?: Record<string, unknown>,
    requestId?: string,
    origin?: ToolCallOrigin,
  ): Promise<ToolResult> {
    return this.transport.request('app.execute-tool', {
      appId,
      tool,
      ...(input ? { input } : {}),
      ...(requestId ? { requestId } : {}),
      ...(origin ? { origin } : {}),
    })
  }

  /** An Agent App's UI and the files of its web build (AAUI-REQ-1). */
  getUi(appId: string): Promise<AppUiResponse> {
    return this.transport.request('app.get-ui', { appId })
  }

  /** What an Agent App requires of other apps, and the app bound to each (AASTN-REQ-15). */
  listBindings(
    appId: string,
  ): Promise<{ appId: string; canManage: boolean; requirements: AppRequirementView[] }> {
    return this.transport.request('app.list-bindings', { appId })
  }

  /** Bind a requirement to one installation, and no other (AASTN-REQ-15). */
  setBinding(
    appId: string,
    requirement: string,
    targetAppId: string,
  ): Promise<{ appId: string; requirements: AppRequirementView[] }> {
    return this.transport.request('app.set-binding', { appId, requirement, targetAppId })
  }

  removeBinding(appId: string, requirement: string): Promise<{ appId: string; removed: boolean }> {
    return this.transport.request('app.remove-binding', { appId, requirement })
  }

  /** The windows the Agent Apps of a workspace put in the Launcher (AAUI-REQ-2). */
  listUiWindows(workspaceId: string): Promise<{ windows: LauncherUiWindow[] }> {
    return this.transport.request('app.list-ui-windows', { workspaceId })
  }

  /** List available tools for an app (via McaManager); `forUi` asks for the app UI's own list (AAUI-REQ-3). */
  listTools(appId: string, requestId?: string, options?: { forUi?: boolean }): Promise<ToolsListResponse> {
    return this.transport.request('app.list-tools', {
      appId,
      ...(requestId ? { requestId } : {}),
      ...(options?.forUi ? { forUi: true } : {}),
    })
  }

  // --------------------------------------------------------------------------
  // Todo real-time subscriptions
  // --------------------------------------------------------------------------

  /** Subscribe session to real-time todo-list events */
  subscribeTodo(): Promise<{ userId: string }> {
    return this.transport.request('todo.subscribe', {})
  }

  /** Unsubscribe session from real-time todo-list events */
  unsubscribeTodo(): Promise<{ userId: string }> {
    return this.transport.request('todo.unsubscribe', {})
  }

  // --------------------------------------------------------------------------
  // MCA live-test / health
  // --------------------------------------------------------------------------

  /**
   * Run one MCA tool live against the admin's resolved app (admin-gated).
   *
   * Resolves `success: false` on a real tool failure (map to a fail row, D-06).
   * Only throws typed errors — FORBIDDEN / NOT_INSTALLED / validation — which
   * consumers map to the non-runnable / error path (D-13).
   */
  testMcaTool(
    mcaId: string,
    tool: string,
    input?: Record<string, unknown>,
  ): Promise<McaTestResult> {
    // A live test runs the SAME backend path as a normal tool call
    // (mcaManager.executeTool), which cold-starts the MCA container when it is
    // on standby. The backend's container health-wait budget is up to 90s
    // (MCA_HEALTH_TIMEOUT_MS; a source-mounted MCA cold start does a shadow
    // node_modules copy + npm install + tsx compile before its HTTP server
    // binds), plus the SDK's WS-connect wait and real tool execution on top. The
    // default 10s WS request timeout — and even the prior 45s — sit BELOW that
    // budget, so a cold test threw "WsTransport: request timeout —
    // app.test-mca-tool" while the backend was still legitimately spawning.
    // Override with 120s so the client deadline comfortably exceeds the backend
    // spawn budget (the backend still enforces its own timeout underneath).
    return this.transport.request(
      'app.test-mca-tool',
      {
        mcaId,
        tool,
        ...(input ? { input } : {}),
      },
      { timeout: 120_000 },
    )
  }

  /** Report whether an MCA's tools can be run right now (D-12). */
  getMcaResolvability(mcaId: string): Promise<McaResolvability> {
    return this.transport.request('app.get-mca-resolvability', { mcaId })
  }

  /** List the static input schemas for an MCA's tools (D-03/D-04). */
  getMcaToolSchemas(mcaId: string): Promise<{ tools: McaToolSchema[] }> {
    return this.transport.request('app.get-mca-tool-schemas', { mcaId })
  }

  /**
   * Read description + parameters + annotations for the named tools of one app.
   * Workspace-scoped (not admin) — powers the pending-permission detail card.
   */
  getToolDetails(appId: string, toolNames: string[]): Promise<ToolDetailsResponse> {
    return this.transport.request('app.get-tool-details', { appId, toolNames })
  }

  /** Read all persisted MCA tool-health records (D-07/D-08). */
  getMcaHealth(): Promise<{ health: McaHealthRecord[] }> {
    return this.transport.request('app.get-mca-health', {})
  }

  /**
   * Persist a batch of tool-health results (D-07).
   *
   * Batch is 1 element for a per-tool Retest, N for a whole-MCA Test. Payload
   * carries only status + short error — never raw tool input/output (T-08-01).
   */
  recordMcaHealth(
    results: Array<{ mcaId: string; tool: string; status: ToolTestStatus; error?: string }>,
  ): Promise<McaHealthWriteResult> {
    return this.transport.request('app.record-mca-health', { results })
  }

  // --------------------------------------------------------------------------
  // Permissions
  // --------------------------------------------------------------------------

  /** Get tools with permissions for an app */
  getTools(appId: string): Promise<AppToolsResponse> {
    return this.transport.request('app.get-tools', { appId })
  }

  /** Update a single tool's permission */
  updateToolPermission(
    appId: string,
    toolName: string,
    permission: ToolPermission,
  ): Promise<{ success: boolean; appId: string; toolName: string; permission: ToolPermission; summary: ToolPermissionSummary }> {
    return this.transport.request('app.update-tool-permission', { appId, toolName, permission })
  }

  /** Set all tools in an app to the same permission */
  setAllToolPermissions(
    appId: string,
    permission: ToolPermission,
  ): Promise<{ success: boolean; appId: string; permission: ToolPermission; summary: ToolPermissionSummary }> {
    return this.transport.request('app.set-all-tool-permissions', { appId, permission })
  }

  /**
   * Update all permissions for an app
   * @deprecated Use updateToolPermission or setAllToolPermissions instead
   */
  updatePermissions(
    appId: string,
    permissions: { defaultPermission: ToolPermission; tools?: Record<string, ToolPermission> },
  ): Promise<{ success: boolean; appId: string; permissions: unknown; summary: ToolPermissionSummary }> {
    return this.transport.request('app.update-permissions', { appId, permissions })
  }

  /** Respond to a runtime tool permission request */
  toolPermissionResponse(
    requestId: string,
    granted: boolean,
  ): Promise<{ requestId: string; granted: boolean }> {
    return this.transport.request('app.tool-permission-response', { requestId, granted })
  }

  /**
   * Respond to an inline form (request-user-input tool). On `accepted: false`
   * the form stays pending server-side and `errors` carries the validation
   * messages for the user to correct.
   */
  formResponse(
    formRequestId: string,
    payload: { values?: Record<string, string | number | boolean>; notes?: string; dismissed?: boolean },
  ): Promise<{ formRequestId: string; accepted: boolean; errors?: string[]; idempotent?: boolean }> {
    return this.transport.request('app.form-response', { formRequestId, ...payload })
  }
}
