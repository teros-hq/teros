/**
 * HTTP Server for MCAs
 *
 * Provides an HTTP interface for MCAs to receive requests from the backend.
 * This allows MCAs to run as independent containers/services.
 *
 * Endpoints:
 * - POST /tools/call - Execute a tool
 * - GET /tools/list - List available tools
 * - GET /health - Health check
 * - POST /shutdown - Graceful shutdown
 *
 * @see docs/RFC-001-mca-protocol.md
 */

import type {
  McaErrorResponse,
  McaExecutionContext,
  McaHealthStatusResponse,
  McaToolCallRequest,
  McaToolDefinition,
  McaToolResultResponse,
  McaToolsListResponse,
} from '@teros/shared';
import {
  generateMessageId,
  hashToolArguments,
  MCA_AUTH_REVISION,
  MCA_PROTOCOL_VERSION,
  McaErrorCode,
  McaToolCallReplayGuard,
  verifyRequest,
} from '@teros/shared';
import type { Server as HttpServer } from 'http';
import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { McaBackendClient } from './backend-client';
import type { VolumeStorage, ShareAccess, VolumeEntry, VolumeStat, ShareResult, DocumentStorage, ObjectStorage } from './types';
import { systemSecretsMissingError, userSecretsMissingError } from './secrets-errors';
import { requireNonEmptyId, requireWorkspaceId } from './workspace-scope';

// ============================================================================
// TYPES
// ============================================================================

export interface HttpServerConfig {
  /** Port to listen on */
  port: number;
  /** Host to bind to (default: '0.0.0.0') */
  host?: string;
  /** Request timeout in ms (default: 120000) */
  timeout?: number;
}

export type ToolHandler = (
  args: Record<string, unknown>,
  context: ToolContext,
) => Promise<unknown> | unknown;

export interface ToolContext {
  /** Execution context from request */
  execution: McaExecutionContext;
  /** Request ID */
  requestId: string;
  /** Backend client for MCA → Backend calls (null if no callbackUrl) */
  backend: McaBackendClient | null;
  /**
   * AbortSignal that fires when the backend caller cancels the request.
   * Handlers SHOULD honor this signal to avoid wasted work / leaked
   * side effects. Fires when `req.on('close')` is triggered (client closed
   * the HTTP connection mid-call).
   *
   * Handlers that ignore this signal still work (their result is discarded
   * by the backend's `cancellation_applied` guard) but waste compute and
   * may commit side effects after the cancel point. Added in turn redesign
   * Phase 2.0.
   */
  signal: AbortSignal;

  // ==========================================================================
  // SECRETS
  // ==========================================================================

  getSystemSecrets: () => Promise<Record<string, string>>;
  getUserSecrets: () => Promise<Record<string, string>>;
  updateUserSecrets: (secrets: Record<string, string>) => Promise<void>;

  // ==========================================================================
  // RESOURCES: AGENTS
  // ==========================================================================

  agentList: (workspaceId?: string) => Promise<{ agents: any[] }>;
  agentGet: (agentId: string) => Promise<any>;
  agentCreate: (data: {
    name: string;
    fullName: string;
    role: string;
    intro: string;
    workspaceId?: string;
  }) => Promise<any>;
  agentUpdate: (
    agentId: string,
    data: {
      name?: string;
      fullName?: string;
      role?: string;
      intro?: string;
      responseStyle?: string;
      avatarUrl?: string;
      context?: string;
      /** CCR-REQ-1: 'claude-code' marks the agent a runner, null clears it. */
      runner?: 'claude-code' | null;
    },
  ) => Promise<any>;
  agentDelete: (agentId: string) => Promise<any>;
  agentAppsList: (agentId: string) => Promise<{ apps: any[] }>;
  agentProvidersGet: (agentId: string) => Promise<any>;
  /** Legacy — providerIds is ignored by the backend (pin-only set, 2026-10-21). */
  agentProvidersSet: (
    agentId: string,
    providerIds: string[],
    options?: { selectedProviderId?: string | null; selectedModelId?: string | null; reason?: string },
  ) => Promise<any>;
  agentModelSet: (
    agentId: string,
    providerId: string,
    modelId: string,
    options?: { reason?: string; allowReserved?: boolean },
  ) => Promise<any>;
  agentModelReset: (agentId: string, options?: { reason?: string }) => Promise<any>;

  // ==========================================================================
  // RESOURCES: PROVIDERS
  // ==========================================================================

  providerList: () => Promise<{ providers: any[] }>;

  // ==========================================================================
  // RESOURCES: WORKSPACES
  // ==========================================================================

  workspaceList: () => Promise<{ workspaces: any[] }>;
  workspaceGet: (workspaceId: string) => Promise<any>;
  workspaceCreate: (data: { name: string; description?: string }) => Promise<any>;
  workspaceUpdate: (
    workspaceId: string,
    data: { name?: string; description?: string; context?: string },
  ) => Promise<any>;
  workspaceArchive: (workspaceId: string) => Promise<any>;
  workspaceMemberAdd: (workspaceId: string, userId: string, role: string) => Promise<any>;
  workspaceMemberRemove: (workspaceId: string, userId: string) => Promise<any>;
  workspaceMemberUpdate: (workspaceId: string, userId: string, role: string) => Promise<any>;

  // ==========================================================================
  // RESOURCES: APPS
  // ==========================================================================

  appGet: (appId: string) => Promise<any>;
  appInstall: (mcaId: string, name?: string, workspaceId?: string) => Promise<any>;
  appUninstall: (appId: string) => Promise<any>;
  appRename: (appId: string, name: string) => Promise<any>;
  appAccessList: (appId: string) => Promise<{ agents: any[] }>;
  appPermissionsGet: (appId: string) => Promise<any>;
  appPermissionsSet: (
    appId: string,
    changes: { all?: string; tools?: Record<string, string> },
  ) => Promise<any>;
  appShowAuth: (appId: string) => Promise<any>;
  appCheckAuth: (appId: string) => Promise<any>;
  /** Agent secret tools (docs/specs/20261031_agent-secret-tools.md). */
  appSetSecret: (
    appId: string,
    key: string,
    value: string,
    options?: { scope?: 'user' | 'app'; alsoRedact?: string[]; agentId?: string },
  ) => Promise<any>;
  appGetSecret: (
    appId: string,
    key: string,
    options?: { scope?: 'user' | 'app' },
  ) => Promise<any>;
  /** Agent secret tools: copy complete app auth across instances (tn_aGVdSrVwIJi9mfvc). Workspace IDs are required — cross-workspace tools always name their workspaces (tn_hj1s2cs1t93g91xq, infra sharded by workspaceId). */
  appCopyAuth: (
    appId: string,
    sourceAppId: string,
    options: { sourceWorkspaceId: string; targetWorkspaceId: string; agentId?: string },
  ) => Promise<any>;
  workspaceAppList: (workspaceId: string) => Promise<{ apps: any[] }>;
  workspaceAgentList: (workspaceId: string) => Promise<{ agents: any[] }>;

  // ==========================================================================
  // RESOURCES: CATALOG
  // ==========================================================================

  catalogList: (category?: string, includeHidden?: boolean) => Promise<{ catalog: any[] }>;

  // ==========================================================================
  // RESOURCES: ACCESS CONTROL
  // ==========================================================================

  accessGrant: (agentId: string, appId: string) => Promise<any>;
  accessRevoke: (agentId: string, appId: string) => Promise<any>;

  // ==========================================================================
  // RESOURCES: SKILLS
  // ==========================================================================

  skillList: (workspaceId: string) => Promise<{ skills: any[] }>;
  skillCreate: (data: {
    workspaceId: string;
    name: string;
    description?: string;
    content: string;
  }) => Promise<any>;
  skillUpdate: (
    skillId: string,
    data: { name?: string; description?: string; content?: string },
  ) => Promise<any>;
  skillDelete: (skillId: string) => Promise<any>;
  skillGrantAccess: (agentId: string, skillId: string) => Promise<any>;
  skillRevokeAccess: (agentId: string, skillId: string) => Promise<any>;
  skillSetEnabled: (agentId: string, skillId: string, enabled: boolean) => Promise<any>;
  skillGetAgentSkills: (agentId: string) => Promise<{ skills: any[] }>;

  // ==========================================================================
  // DATA STORAGE
  // ==========================================================================

  /**
   * Workspace id for data storage. Throws when the call has none.
   * @spec MCAWS-REQ-1
   */
  getScope: () => string;

  /**
   * Get stored data by key. Scoped to the workspace id.
   */
  getData: (key: string) => Promise<{ value: any; exists: boolean }>;

  /**
   * Set data by key. Scoped to the workspace id.
   */
  setData: (key: string, value: any) => Promise<{ success: boolean }>;

  /**
   * Delete data by key. Scoped to the workspace id.
   */
  deleteData: (key: string) => Promise<{ success: boolean; deleted: boolean }>;

  /**
   * List all data keys for the current scope
   */
  listData: () => Promise<{ keys: Array<{ key: string; updatedAt: string }> }>;

  // ==========================================================================
  // VOLUME STORAGE
  // ==========================================================================

  /**
   * Volume storage — unified file-system API for reading/writing files
   * on the workspace volume. All paths are absolute within the volume
   * (e.g. `/workspace/file.txt`).
   */
  volume: VolumeStorage;

  // ==========================================================================
  // SHARE
  // ==========================================================================

  /**
   * Share access — create and revoke public URLs for files on the
   * workspace volume.
   */
  share: ShareAccess;

  // ==========================================================================
  // AGENT APPS: DOCUMENT STORAGE & OBJECT STORAGE
  // ==========================================================================

  /** Document storage — MongoDB-backed key-document store scoped per installation */
  storage: DocumentStorage;
  /** Object storage — filesystem-backed binary store scoped per installation */
  objects: ObjectStorage;
}

/**
 * Optional metadata attached to a tool. Enables clients to handle
 * versioning, deprecation and staged rollout.
 *
 * Re-exported alias of the canonical type in @teros/shared so MCAs can
 * import it directly from the SDK without a separate dependency.
 */
export interface ToolAnnotations {
  /** Semver-like string (e.g. '1.0.0'). Informational. */
  version?: string;
  /** Stability signal. Clients MAY down-rank 'experimental' / 'deprecated'. */
  stability?: 'experimental' | 'stable' | 'deprecated';
  /** Explanation of the deprecation and suggested replacement. */
  deprecationMessage?: string;
  /** Teros — action cannot be undone (delete, send-with-no-unsend). Frontend shows a badge. */
  irreversible?: boolean;
  /** Teros policy — tool NEVER runs without human confirmation; user 'allow' config is ignored. */
  alwaysAsk?: boolean;
  /** Teros policy hint — mutating tool whose write is reversible/private/non-notifying; seeds 'allow' at install time. */
  safeWriteHint?: boolean;
  /** MCP spec hint — tool only reads, never mutates state. Clients MAY auto-approve. */
  readOnlyHint?: boolean;
  /** MCP spec hint — tool may modify or delete state irreversibly. Clients SHOULD confirm. */
  destructiveHint?: boolean;
  /** MCP spec hint — repeating the call with the same args has no extra effect. */
  idempotentHint?: boolean;
  /** MCP spec hint — tool reaches outside the local environment (network, external services). */
  openWorldHint?: boolean;
  /**
   * Catalog presentation (TER-538), author-curated. `summary` is a short
   * human sentence and `group` a domain label (e.g. 'Pages') shown in the
   * catalog detail. Optional — the sync falls back to a heuristic when absent.
   * These never reach the LLM (the model reads `description`).
   */
  summary?: string;
  group?: string;
  /**
   * Plain-text template for the approval card's intent line, with `{param}`
   * placeholders filled from the call's own arguments — e.g.
   * `'Delete the file at {path}'`. Rendered as text, never as markup, and
   * declined when a placeholder names an absent or non-primitive argument.
   */
  intentTemplate?: string;
}

export interface RegisteredTool {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  handler: ToolHandler;
  annotations?: ToolAnnotations;
}

/**
 * Tool configuration - same API as McaServer for compatibility
 */
export interface ToolConfig {
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  handler: ToolHandler;
  /**
   * Optional metadata for versioning and stability signals.
   * Example:
   *   annotations: { version: '1.2.0', stability: 'stable' }
   *
   * When `stability: 'deprecated'`, consider adding `deprecationMessage`
   * describing what replaces the tool. Propagated to tools.list so
   * clients can skip or warn about deprecated tools.
   */
  annotations?: ToolAnnotations;
}

/**
 * Server configuration - same API as McaServer for compatibility
 */
export interface McaHttpServerConfig {
  /** MCA ID (e.g., 'mca.teros.core') */
  id: string;
  /** Display name */
  name: string;
  /** Version string */
  version: string;
  /** Port to listen on (default: from PORT env or 3000) */
  port?: number;
  /** Host to bind to (default: '0.0.0.0') */
  host?: string;
  /** Request timeout in ms (default: 120000) */
  timeout?: number;
}

export type HealthCheckFn = () =>
  | Promise<{ status: 'ready' | 'not_ready' | 'degraded'; message?: string }>
  | { status: 'ready' | 'not_ready' | 'degraded'; message?: string };

/**
 * Callback the transport calls after a tool succeeds.
 * If it returns a `RenderedOutput`, the transport includes it in the
 * `tool_result` response's `rendered` field.
 *
 * Set by `McaServer` via `setRendererDispatch()` when UI resources
 * are registered. The callback receives the tool name, the raw tool
 * result, and the tool context so it can invoke the bound resource
 * handler and render the output.
 */
export type RendererDispatchFn = (
  toolName: string,
  toolResult: unknown,
  context: ToolContext,
) => Promise<{ format: 'text' | 'markdown' | 'html'; content: string; resource: string; resourceType: string } | undefined>;

/**
 * Returns the `structuredContent` property if the value is a non-null
 * object that declares it — typically a handler that returned
 * `{ content, structuredContent }`. Otherwise undefined.
 */
function extractStructuredContent(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  const maybe = value as { structuredContent?: unknown };
  return maybe.structuredContent;
}

/**
 * Returns the `attachments` property if the value is a non-null
 * object that declares it — typically a handler that returned
 * `{ text, attachments }`. Otherwise undefined.
 */
function extractAttachments(value: unknown): Array<{ url: string; mime: string; filename?: string }> | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const maybe = value as { attachments?: Array<{ url: string; mime: string; filename?: string }> };
  if (Array.isArray(maybe.attachments)) return maybe.attachments;
  return undefined;
}

// ============================================================================
// BUILD RESOURCE METHODS
// ============================================================================

/**
 * Build resource methods for ToolContext from a backend client
 */
/** @spec MCAWS-REQ-1 */
export function buildResourceMethods(
  backendClient: McaBackendClient | null,
  execution: { workspaceId?: string; userId: string; requestId?: string },
  errorPrefix: string,
): Omit<ToolContext, 'execution' | 'requestId' | 'backend' | 'signal'> {
  const requireClient = () => {
    if (!backendClient) {
      throw new Error(`${errorPrefix}: no callbackUrl configured`);
    }
    return backendClient;
  };

  const scope = () => requireWorkspaceId(execution.workspaceId);

  return {
    // Secrets
    getSystemSecrets: async () => {
      const response = await requireClient().getSystemSecrets();
      if (!response.secrets) {
        throw systemSecretsMissingError(response.error);
      }
      return response.secrets;
    },
    getUserSecrets: async () => {
      const response = await requireClient().getUserSecrets();
      if (!response.secrets) {
        throw userSecretsMissingError(response.error);
      }
      return response.secrets;
    },
    updateUserSecrets: async (secrets: Record<string, string>) => {
      await requireClient().updateUserSecrets(secrets);
    },

    // Agents
    agentList: (workspaceId) => requireClient().agentList(workspaceId),
    agentGet: (agentId) => requireClient().agentGet(agentId),
    agentCreate: (data) => requireClient().agentCreate(data),
    agentUpdate: (agentId, data) => requireClient().agentUpdate(agentId, data),
    agentDelete: (agentId) => requireClient().agentDelete(agentId),
    agentAppsList: (agentId) => requireClient().agentAppsList(agentId),
    agentProvidersGet: (agentId) => requireClient().agentProvidersGet(agentId),
    agentProvidersSet: (agentId, providerIds, options) =>
      requireClient().agentProvidersSet(agentId, providerIds, options),
    agentModelSet: (agentId, providerId, modelId, options) =>
      requireClient().agentModelSet(agentId, providerId, modelId, options),
    agentModelReset: (agentId, options) => requireClient().agentModelReset(agentId, options),

    // Providers
    providerList: () => requireClient().providerList(),

    // Workspaces
    workspaceList: () => requireClient().workspaceList(),
    workspaceGet: (workspaceId) => requireClient().workspaceGet(workspaceId),
    workspaceCreate: (data) => requireClient().workspaceCreate(data),
    workspaceUpdate: (workspaceId, data) => requireClient().workspaceUpdate(workspaceId, data),
    workspaceArchive: (workspaceId) => requireClient().workspaceArchive(workspaceId),
    workspaceMemberAdd: (workspaceId, userId, role) =>
      requireClient().workspaceMemberAdd(workspaceId, userId, role),
    workspaceMemberRemove: (workspaceId, userId) =>
      requireClient().workspaceMemberRemove(workspaceId, userId),
    workspaceMemberUpdate: (workspaceId, userId, role) =>
      requireClient().workspaceMemberUpdate(workspaceId, userId, role),

    // Apps
    appGet: (appId) => requireClient().appGet(appId),
    appInstall: (mcaId, name, workspaceId) => requireClient().appInstall(mcaId, name, workspaceId),
    appUninstall: (appId) => requireClient().appUninstall(appId),
    appRename: (appId, name) => requireClient().appRename(appId, name),
    appAccessList: (appId) => requireClient().appAccessList(appId),
    appPermissionsGet: (appId) => requireClient().appPermissionsGet(appId),
    appPermissionsSet: (appId, changes) => requireClient().appPermissionsSet(appId, changes),
    appShowAuth: (appId) => requireClient().appShowAuth(appId),
    appCheckAuth: (appId) => requireClient().appCheckAuth(appId),
    appSetSecret: (appId, key, value, options) =>
      requireClient().appSetSecret(appId, key, value, options),
    appGetSecret: (appId, key, options) => requireClient().appGetSecret(appId, key, options),
    appCopyAuth: (appId, sourceAppId, options) =>
      requireClient().appCopyAuth(appId, sourceAppId, options),
    workspaceAppList: (workspaceId) => requireClient().workspaceAppList(workspaceId),
    workspaceAgentList: (workspaceId) => requireClient().workspaceAgentList(workspaceId),

    // Catalog
    catalogList: (category, includeHidden) => requireClient().catalogList(category, includeHidden),

    // Access Control
    accessGrant: (agentId, appId) => requireClient().accessGrant(agentId, appId),
    accessRevoke: (agentId, appId) => requireClient().accessRevoke(agentId, appId),

    // Skills
    skillList: (workspaceId) => requireClient().skillList(workspaceId),
    skillCreate: (data) => requireClient().skillCreate(data),
    skillUpdate: (skillId, data) => requireClient().skillUpdate(skillId, data),
    skillDelete: (skillId) => requireClient().skillDelete(skillId),
    skillGrantAccess: (agentId, skillId) => requireClient().skillGrantAccess(agentId, skillId),
    skillRevokeAccess: (agentId, skillId) => requireClient().skillRevokeAccess(agentId, skillId),
    skillSetEnabled: (agentId, skillId, enabled) =>
      requireClient().skillSetEnabled(agentId, skillId, enabled),
    skillGetAgentSkills: (agentId) => requireClient().skillGetAgentSkills(agentId),

    // Data Storage. Scope is the workspace id, checked before the client.
    getScope: () => scope(),
    getData: (key) => {
      const workspaceId = scope();
      return requireClient().getData(key, workspaceId);
    },
    setData: (key, value) => {
      const workspaceId = scope();
      return requireClient().setData(key, value, workspaceId);
    },
    deleteData: (key) => {
      const workspaceId = scope();
      return requireClient().deleteData(key, workspaceId);
    },
    listData: () => {
      const workspaceId = scope();
      return requireClient().listData(workspaceId);
    },

    // Volume Storage — unified file-system API via file_volume_* callbacks
    volume: {
      list: async (path: string): Promise<VolumeEntry[]> => {
        const workspaceId = scope();
        const res = await requireClient().volumeList(path, workspaceId);
        return res.entries;
      },
      read: async (path: string): Promise<string | null> => {
        const workspaceId = scope();
        const res = await requireClient().volumeRead(path, workspaceId);
        return res.data;
      },
      write: async (path: string, data: string): Promise<void> => {
        const workspaceId = scope();
        await requireClient().volumeWrite(path, data, workspaceId);
      },
      delete: async (path: string, options?: { recursive?: boolean }): Promise<void> => {
        const workspaceId = scope();
        await requireClient().volumeDelete(path, workspaceId, options?.recursive);
      },
      stat: async (path: string): Promise<VolumeStat | null> => {
        const workspaceId = scope();
        const res = await requireClient().volumeStat(path, workspaceId);
        return res.stat;
      },
      mkdir: async (path: string): Promise<void> => {
        const workspaceId = scope();
        await requireClient().volumeMkdir(path, workspaceId);
      },
      getTempPath: (filename: string): string => {
        const sessionId = requireNonEmptyId('MCA_REQUEST_ID', execution.requestId);
        return `/tmp/${sessionId}/${filename}`;
      },
    },

    // Share — create and revoke public URLs via file_share/file_revoke callbacks
    share: {
      share: async (path: string, options?: { mutable?: boolean; expiresIn?: number }): Promise<ShareResult> => {
        const workspaceId = scope();
        return requireClient().fileShare(path, workspaceId, options);
      },
      revoke: async (url: string): Promise<void> => {
        await requireClient().fileRevoke(url);
      },
    },

    // Document Storage — MongoDB-backed document store via /agent-apps/storage/* endpoints
    storage: {
      put: (collection: string, documentId: string, document: Record<string, unknown>) => {
        scope();
        return requireClient().storagePut(collection, documentId, document);
      },
      get: (collection: string, documentId: string) => {
        scope();
        return requireClient().storageGet(collection, documentId);
      },
      query: (collection: string, filter?: Record<string, unknown>, limit?: number) => {
        scope();
        return requireClient().storageQuery(collection, filter, limit);
      },
      update: (collection: string, documentId: string, patch: Record<string, unknown>) => {
        scope();
        return requireClient().storageUpdate(collection, documentId, patch);
      },
      delete: (collection: string, documentId: string) => {
        scope();
        return requireClient().storageDelete(collection, documentId);
      },
    },

    // Object Storage — filesystem-backed blob store via /agent-apps/objects/* endpoints
    objects: {
      put: (data: Buffer, contentType: string, metadata?: Record<string, string>) =>
        requireClient().objectPut(data, contentType, metadata),
      get: (objectId: string) =>
        requireClient().objectGet(objectId),
      delete: (objectId: string) =>
        requireClient().objectDelete(objectId),
      list: () =>
        requireClient().objectList(),
    },
  };
}

// ============================================================================
// HTTP MCA SERVER
// ============================================================================

export class McaHttpServer {
  private httpConfig: Required<HttpServerConfig>;
  private server: HttpServer | null = null;
  private tools = new Map<string, RegisteredTool>();
  private healthCheckFn: HealthCheckFn | null = null;
  private rendererDispatchFn: RendererDispatchFn | null = null;
  private startTime = Date.now();
  private mcaId: string;
  private mcaName: string;
  private mcaVersion: string;
  private isShuttingDown = false;
  /** toolCallIds already accepted by this process (MCASIG-REQ-4). */
  private replayGuard = new McaToolCallReplayGuard();

  /**
   * Create an MCA HTTP server
   *
   * @example
   * // New unified API (same as McaServer)
   * const server = new McaHttpServer({
   *   id: 'mca.teros.core',
   *   name: 'Teros Core',
   *   version: '1.0.0',
   * });
   *
   * // Legacy API (deprecated)
   * const server = new McaHttpServer('mca.teros.core', '1.0.0', { port: 3000 });
   */
  constructor(
    configOrId: McaHttpServerConfig | string,
    versionOrConfig?: string | HttpServerConfig,
    legacyConfig?: HttpServerConfig,
  ) {
    // Handle both new and legacy constructor signatures
    if (typeof configOrId === 'string') {
      // Legacy: new McaHttpServer(id, version, config)
      this.mcaId = configOrId;
      this.mcaName = configOrId;
      this.mcaVersion = versionOrConfig as string;
      const config = legacyConfig || { port: parseInt(process.env.PORT || '3000', 10) };
      this.httpConfig = {
        port: config.port,
        host: config.host ?? '0.0.0.0',
        timeout: config.timeout ?? 120000,
      };
    } else {
      // New: new McaHttpServer({ id, name, version, port?, host?, timeout? })
      this.mcaId = configOrId.id;
      this.mcaName = configOrId.name;
      this.mcaVersion = configOrId.version;
      this.httpConfig = {
        port: configOrId.port ?? parseInt(process.env.PORT || '3000', 10),
        host: configOrId.host ?? '0.0.0.0',
        timeout: configOrId.timeout ?? 120000,
      };
    }
  }

  /**
   * Register a tool (same API as McaServer)
   *
   * @example
   * server.tool('my-tool', {
   *   description: 'Does something',
   *   parameters: { type: 'object', properties: { input: { type: 'string' } } },
   *   handler: async (args, context) => { return 'result'; }
   * });
   */
  tool(name: string, config: ToolConfig): void {
    console.log(`[McaHttpServer:${this.mcaId}] Registered tool: ${name}`);
    this.tools.set(name, {
      name,
      description: config.description,
      parameters: config.parameters,
      handler: config.handler,
      annotations: config.annotations,
    });
  }

  /**
   * Register a tool (legacy method, use tool() instead)
   * @deprecated Use tool(name, config) instead
   */
  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  /**
   * Set health check function
   */
  setHealthCheck(fn: HealthCheckFn): void {
    this.healthCheckFn = fn;
  }

  /**
   * Set the renderer dispatch callback.
   *
   * Called by `McaServer` when UI resources are registered. After a tool
   * handler succeeds, the transport calls this callback with the tool
   * name and result. If it returns a `RenderedOutput`, the transport
   * includes it in the `tool_result` response.
   */
  setRendererDispatch(fn: RendererDispatchFn): void {
    this.rendererDispatchFn = fn;
  }

  /**
   * Start the HTTP server
   */
  async start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = createServer((req, res) => {
        this.handleRequest(req, res).catch((error) => {
          console.error(`[McaHttpServer] Unhandled error:`, error);
          this.sendError(res, 500, McaErrorCode.INTERNAL_ERROR, error.message);
        });
      });

      this.server.timeout = this.httpConfig.timeout;

      this.server.on('error', (error) => {
        reject(error);
      });

      this.server.listen(this.httpConfig.port, this.httpConfig.host, () => {
        console.log(
          `[McaHttpServer:${this.mcaId}] Listening on http://${this.httpConfig.host}:${this.httpConfig.port}`,
        );
        resolve();
      });
    });
  }

  /**
   * Stop the HTTP server
   */
  async stop(): Promise<void> {
    this.isShuttingDown = true;

    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }

      this.server.close(() => {
        console.log(`[McaHttpServer:${this.mcaId}] Stopped`);
        this.server = null;
        resolve();
      });
    });
  }

  /**
   * Handle incoming HTTP request
   */
  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url || '/';
    const method = req.method || 'GET';

    // CORS headers — MCA HTTP server is server-to-server (backend → MCA container),
    // never browser-facing. No ACAO needed; methods/headers suffice for preflight.
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Route requests
    if (url === '/health' && method === 'GET') {
      await this.handleHealth(req, res);
    } else if (url === '/tools/list' && method === 'GET') {
      await this.handleListTools(req, res);
    } else if (url === '/tools/call' && method === 'POST') {
      await this.handleToolCall(req, res);
    } else if (url === '/shutdown' && method === 'POST') {
      await this.handleShutdown(req, res);
    } else {
      this.sendError(res, 404, 'NOT_FOUND', `Unknown endpoint: ${method} ${url}`);
    }
  }

  /**
   * Handle GET /health
   */
  private async handleHealth(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = generateMessageId();

    let status: 'ready' | 'not_ready' | 'degraded' = 'ready';
    let message = 'MCA is running';

    if (this.isShuttingDown) {
      status = 'not_ready';
      message = 'MCA is shutting down';
    } else if (this.healthCheckFn) {
      try {
        const result = await this.healthCheckFn();
        status = result.status;
        message = result.message || message;
      } catch (error: unknown) {
        status = 'not_ready';
        message = error instanceof Error ? error.message : 'Health check failed';
      }
    }

    const response: McaHealthStatusResponse = {
      id: requestId,
      type: 'health_status',
      timestamp: new Date().toISOString(),
      version: MCA_PROTOCOL_VERSION,
      status,
      message,
      uptime: Math.floor((Date.now() - this.startTime) / 1000),
      authRevision: MCA_AUTH_REVISION,
    };

    this.sendJson(res, 200, response);
  }

  /**
   * Handle GET /tools/list
   */
  private async handleListTools(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = generateMessageId();

    const tools: McaToolDefinition[] = Array.from(this.tools.values())
      .filter((tool) => !tool.name.startsWith('_'))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
      }));

    const response: McaToolsListResponse = {
      id: requestId,
      type: 'tools_list',
      timestamp: new Date().toISOString(),
      version: MCA_PROTOCOL_VERSION,
      tools,
    };

    this.sendJson(res, 200, response);
  }

  /**
   * Handle POST /tools/call
   */
  private async handleToolCall(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startTime = Date.now();

    // Parse request body
    let body: McaToolCallRequest;
    try {
      body = await this.parseJsonBody<McaToolCallRequest>(req);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Invalid JSON';
      this.sendError(res, 400, McaErrorCode.INVALID_MESSAGE, message);
      return;
    }

    const requestId = body.id || generateMessageId();
    const toolName = body.tool;
    const args = body.arguments || {};
    const context = body.context;

    // ── Request signature verification (incident-2026-08-14 Layer B, MCASIG) ─
    //
    // Every tool-call request from the backend must carry an HMAC-SHA256
    // signature over (userId, workspaceId, appId, toolCallId, tool, argsHash,
    // signedAt) using the per-container request signing secret. This
    // prevents a request destined for container A from being executed on
    // container B, and binds the signature to this exact order: argsHash is
    // computed here from the arguments received, so a different tool or
    // different arguments don't verify (MCASIG-REQ-2). A verified order is
    // then accepted once and only inside the time window (MCASIG-REQ-3/4).
    //
    // The secret is `MCA_REQUEST_SIGNING_SECRET`, injected by the backend as
    // an env var when the container starts. It is never transmitted — not in
    // the request, and not as the callback Bearer: `MCA_CALLBACK_TOKEN` is a
    // different secret that only authorizes MCA→backend callbacks
    // (MCAKEY-REQ-1, MCAKEY-REQ-3).
    //
    // Enforcement is controlled by `MCA_REQUIRE_SIGNATURE` (default: true).
    // During rollout, setting it to 'false' allows unsigned requests through
    // (logged as warnings) so existing containers can be upgraded without
    // breaking. Once all containers run the new SDK, set to 'true' (or
    // remove the env var) to enforce.
    const requireSignature = process.env.MCA_REQUIRE_SIGNATURE !== 'false';
    let guardedToolCallId: string | undefined;
    const requestSigningSecret = process.env.MCA_REQUEST_SIGNING_SECRET;

    if (requireSignature) {
      if (!context?.signature || !context?.toolCallId || context.signedAt === undefined) {
        console.error(
          `[McaHttpServer:${this.mcaId}] Rejected tool call: missing signature or toolCallId ` +
            `(tool=${toolName}, userId=${context?.userId ?? 'none'}, ` +
            `workspaceId=${context?.workspaceId ?? 'none'}, appId=${context?.appId ?? 'none'})`,
        );
        this.sendError(
          res,
          403,
          'UNAUTHORIZED',
          'Request missing signature or toolCallId. Authentication required.',
          requestId,
        );
        return;
      }

      if (!requestSigningSecret) {
        console.error(
          `[McaHttpServer:${this.mcaId}] Rejected tool call: MCA_REQUEST_SIGNING_SECRET not set on container — ` +
            'cannot verify signature. This container is misconfigured.',
        );
        this.sendError(
          res,
          500,
          McaErrorCode.INTERNAL_ERROR,
          'Container authentication secret not configured. Contact support.',
          requestId,
        );
        return;
      }

      const isValid = verifyRequest(
        {
          userId: context.userId,
          workspaceId: requireWorkspaceId(context.workspaceId),
          appId: context.appId,
          toolCallId: context.toolCallId,
          tool: toolName,
          argsHash: hashToolArguments(body.arguments),
          signedAt: context.signedAt,
        },
        context.signature,
        requestSigningSecret,
      );

      if (!isValid) {
        console.error(
          `[McaHttpServer:${this.mcaId}] Rejected tool call: invalid signature ` +
            `(tool=${toolName}, userId=${context.userId}, ` +
            `workspaceId=${context.workspaceId ?? 'none'}, appId=${context.appId})`,
        );
        this.sendError(
          res,
          403,
          'UNAUTHORIZED',
          'Request signature verification failed. This request is not authorized for this container.',
          requestId,
        );
        return;
      }

      // Freshness and single use (MCASIG-REQ-3, MCASIG-REQ-4). FORBIDDEN, not
      // UNAUTHORIZED: the route and the secret are right, so the backend must
      // not treat this as a stale container and respawn it.
      const replayCheck = this.replayGuard.accept(context.toolCallId, context.signedAt);
      if (replayCheck !== 'accepted') {
        console.error(
          `[McaHttpServer:${this.mcaId}] Rejected tool call: ${replayCheck} ` +
            `(tool=${toolName}, toolCallId=${context.toolCallId}, signedAt=${context.signedAt})`,
        );
        this.sendError(
          res,
          replayCheck === 'running' ? 409 : 403,
          McaErrorCode.FORBIDDEN,
          replayCheck === 'replayed'
            ? 'Request rejected: this toolCallId was already processed.'
            : replayCheck === 'running'
              ? 'Request rejected: an earlier attempt of this tool call is still running; it was not started again.'
              : 'Request rejected: signature timestamp is outside the accepted window.',
          requestId,
        );
        return;
      }
      guardedToolCallId = context.toolCallId;
    } else if (context?.signature) {
      // Signature present but enforcement disabled — log for observability
      console.warn(
        `[McaHttpServer:${this.mcaId}] Signature present but enforcement disabled (MCA_REQUIRE_SIGNATURE=false)`,
      );
    }

    // Find tool
    const tool = this.tools.get(toolName);
    if (!tool) {
      if (guardedToolCallId) this.replayGuard.complete(guardedToolCallId);
      this.sendError(
        res,
        404,
        McaErrorCode.TOOL_NOT_FOUND,
        `Tool not found: ${toolName}`,
        requestId,
      );
      return;
    }

    // Capture client-disconnect as an AbortSignal so the tool handler can
    // short-circuit when the backend cancels the request. Tool handlers that
    // ignore `context.signal` still work (their result is discarded by the
    // backend) but waste compute and may commit side effects after cancel.
    // Added in turn redesign Phase 2.0.
    //
    // Pattern: tie the AbortController to the socket lifecycle and clean up
    // the listener when the response settles. Idiomatic Node.js per:
    //   https://betterstack.com/community/guides/scaling-nodejs/understanding-abortcontroller/
    //   https://nearform.com/insights/using-abortsignal-in-node-js/
    const abortController = new AbortController();
    const onSocketClose = () => {
      if (!res.writableEnded) {
        abortController.abort(new Error('Client closed connection'));
      }
    };
    req.socket.once('close', onSocketClose);
    res.once('finish', () => req.socket.off('close', onSocketClose));
    res.once('close', () => req.socket.off('close', onSocketClose));

    // Execute tool
    try {
      // Create backend client if callbackUrl is available
      const backendClient = context.callbackUrl
        ? new McaBackendClient({
            callbackUrl: context.callbackUrl,
            appId: context.appId,
            mcaId: this.mcaId,
            callbackToken: process.env.MCA_CALLBACK_TOKEN,
          })
        : null;

      // Build full tool context with resource methods
      const toolContext: ToolContext = {
        execution: context,
        requestId,
        backend: backendClient,
        signal: abortController.signal,
        ...buildResourceMethods(
          backendClient,
          { ...context, requestId: context.requestId || requestId },
          'Cannot access resources',
        ),
      };

      // MUW-F3: Per-execution credential override for personal apps.
      //
      // When the backend passes `credentials` in the execution context
      // (personal apps with per-user OAuth), override `getUserSecrets()` to
      // return those credentials directly — no WS roundtrip, no global state.
      // This eliminates the race where concurrent users on the same MCA
      // process could see each other's tokens via the global WS push.
      if (context.credentials) {
        const injectedCredentials = context.credentials;
        toolContext.getUserSecrets = async () => injectedCredentials;
      }

      const result = await tool.handler(args, toolContext);
      const duration = Date.now() - startTime;

      // If the handler returned { content, structuredContent } explicitly
      // (MCP 2025-11-25 shape), propagate structuredContent as a sibling of
      // `result` so clients can consume the typed object without re-parsing
      // the text content. Legacy returns (plain objects / strings) go
      // through `result` only — shape unchanged.
      const structuredContent = extractStructuredContent(result);

      // Extract attachments from handler result if it declares them
      const attachments = extractAttachments(result);

      // ── Renderer dispatch ──────────────────────────────────────────────
      //
      // After the tool succeeds, if a renderer dispatch callback is
      // registered (set by McaServer when UI resources exist), call it
      // with the tool name and result. If a bound UI resource exists,
      // the callback invokes its handler, renders the UiResourceData, and
      // returns a RenderedOutput that we include in the response.
      //
      // Rendering is best-effort: errors are caught inside the callback
      // and never affect the tool result. If the callback returns
      // undefined (no bound resources or all handlers failed), the
      // `rendered` field is simply omitted.
      let rendered: { format: 'text' | 'markdown' | 'html'; content: string; resource: string; resourceType: string } | undefined;
      if (this.rendererDispatchFn) {
        try {
          rendered = await this.rendererDispatchFn(toolName, result, toolContext);
        } catch {
          // Renderer dispatch itself threw — log and continue without rendered output
          rendered = undefined;
        }
      }

      const response: McaToolResultResponse = {
        id: requestId,
        type: 'tool_result',
        timestamp: new Date().toISOString(),
        version: MCA_PROTOCOL_VERSION,
        success: true,
        result,
        ...(structuredContent !== undefined ? { structuredContent } : {}),
        ...(attachments !== undefined ? { attachments } : {}),
        ...(rendered !== undefined ? { rendered } : {}),
        duration,
      };

      this.sendJson(res, 200, response);
    } catch (error: unknown) {
      const duration = Date.now() - startTime;
      const message = error instanceof Error ? error.message : String(error);

      const response: McaToolResultResponse = {
        id: requestId,
        type: 'tool_result',
        timestamp: new Date().toISOString(),
        version: MCA_PROTOCOL_VERSION,
        success: false,
        error: {
          code: McaErrorCode.INTERNAL_ERROR,
          message,
        },
        duration,
      };

      this.sendJson(res, 200, response); // 200 because tool executed, just returned error
    } finally {
      if (guardedToolCallId) {
        if (abortController.signal.aborted) this.replayGuard.release(guardedToolCallId);
        else this.replayGuard.complete(guardedToolCallId);
      }
    }
  }

  /**
   * Handle POST /shutdown
   */
  private async handleShutdown(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const requestId = generateMessageId();

    this.sendJson(res, 200, {
      id: requestId,
      type: 'shutdown_ack',
      timestamp: new Date().toISOString(),
      version: MCA_PROTOCOL_VERSION,
    });

    // Graceful shutdown after response
    setTimeout(() => {
      this.stop();
    }, 100);
  }

  /**
   * Parse JSON body from request
   */
  private parseJsonBody<T>(req: IncomingMessage): Promise<T> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;

      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;

        // Limit body size (10MB)
        if (size > 10 * 1024 * 1024) {
          reject(new Error('Request body too large'));
        }
      });

      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(parsed);
        } catch (error) {
          reject(new Error('Invalid JSON body'));
        }
      });

      req.on('error', reject);
    });
  }

  /**
   * Send JSON response
   */
  private sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  /**
   * Send error response
   */
  private sendError(
    res: ServerResponse,
    statusCode: number,
    code: string,
    message: string,
    requestId?: string,
  ): void {
    const response: McaErrorResponse = {
      id: requestId || generateMessageId(),
      type: 'error',
      timestamp: new Date().toISOString(),
      version: MCA_PROTOCOL_VERSION,
      error: { code, message },
    };

    this.sendJson(res, statusCode, response);
  }

  /**
   * Get server info
   */
  get info(): { host: string; port: number; url: string } {
    return {
      host: this.httpConfig.host,
      port: this.httpConfig.port,
      url: `http://${this.httpConfig.host}:${this.httpConfig.port}`,
    };
  }

  /** Get MCA configuration */
  get config(): { id: string; name: string; version: string } {
    return {
      id: this.mcaId,
      name: this.mcaName,
      version: this.mcaVersion,
    };
  }
}
