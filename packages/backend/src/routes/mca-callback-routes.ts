/**
 * MCA Callback Routes
 *
 * HTTP endpoints for MCA → Backend communication.
 * These routes receive callbacks from MCAs running in containers.
 *
 * Base path: /mca/callback/:channelId/*
 *
 * @see docs/rfc-003-mca-endpoints.md
 */

import type {
  // Layer 2: Events
  EmitEventRequest,
  EmitEventResponse,
  // Layer 5: Auth
  GetSystemSecretsRequest,
  GetSystemSecretsResponse,
  GetUserSecretsRequest,
  GetUserSecretsResponse,
  ReportAuthErrorRequest,
  ReportAuthErrorResponse,
  // Lifecycle
  ReportHealthRequest,
  ReportHealthResponse,
  UpdateUserSecretsRequest,
  UpdateUserSecretsResponse,
} from '@teros/shared';
import { isCloudEdition, readGrantHook } from '@teros/shared';
import { emailSender } from '../services/email-service';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Db } from 'mongodb';
import { AgentMailboxService } from '../services/agent-mailbox-service';
import type { AgentInstance } from '../types/database';
import { warnOnCatalogDrift } from '../services/event-catalog-drift';
import type { AuthManager } from '../auth/auth-manager';
import type { McaOAuth } from '../auth/mca-oauth';
import type { AppRequestService } from '../services/app-requests/app-request-service';
import type { SecretsManager } from '../secrets/secrets-manager';
import type { MCAEventSubscriptionService } from '../services/mca-event-subscription-service';
import type { McaContainerManager } from '../services/mca-container-manager';
import type { Rules } from '../models/mca-event-subscriptions';
import type { AgentProvisioningService } from '../services/agent-provisioning-service';
import type { McaService } from '../services/mca-service';
import type { McaManager } from "../services/mca-manager";
import type { PubSubService } from '../services/pubsub-service';
import type { VolumeService } from '../services/volume-service';
import type { WorkspaceService } from '../services/workspace-service';
import type { UserService } from '../auth/user-service';
import * as resources from './mca-resources-handlers';
import { CallbackHandlers } from '../services/agent-apps';
import { AGENT_APPS_CALLBACK_ROUTES } from './agent-apps-callback-paths';
import { handleMcaAction } from '../mca-actions';
import { config } from '../config';
import { pointCloudLinksAtThisInstall } from '../lib/self-hosted-links';
import { configuredEmailOrigin, notificationBanner } from '../lib/email-links';
import { createLogger } from '../lib/logger';
import { AgentScopeError, resolveAgentScope, scopeResourceCall } from '../auth/agent-scope';
import { isMcaCallGrantId, redactMcaCallGrants, resolveMcaCallGrant } from '../services/mca-call-grants';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const log = createLogger('McaCallback');

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ============================================================================
// TYPES
// ============================================================================

export interface McaCallbackRoutesConfig {
  db: Db;
  secretsManager: SecretsManager;
  authManager: AuthManager;
  workspaceService: WorkspaceService;
  /** Resolves invitee accounts by email for POST /resources/workspaces/:id/members. */
  userService: UserService;
  volumeService: VolumeService;
  /** Single creation path for agents (POST /resources/agents). */
  provisioningService: AgentProvisioningService;
  /**
   * App installation via agent (`install-app` → POST /resources/apps).
   * Must be the container singleton (the one that receives setOnToolCacheInvalidate
   * from the WebSocketHandler) so the auto-grant to superagents refreshes the
   * tools of active conversations without a restart.
   */
  mcaService: McaService;
  /** MCA manager — used to load tool annotations for permissions views. */
  mcaManager?: McaManager | null;
  /**
   * PubSub used to emit `agent.created` when an agent creates another agent
   * via the `agent-create` tool (POST /resources/agents). Without it the
   * navbar of connected clients never finds out (the UI route does emit).
   */
  pubSubService: PubSubService;
  mcaEventSubscriptionService?: MCAEventSubscriptionService;
  /**
   * Container manager used to verify MCA_CALLBACK_TOKEN on secret endpoints.
   * When provided, /secrets/system and /secrets/user require a valid Bearer token.
   */
  containerManager?: McaContainerManager;
  /**
   * MCA OAuth client — used to lazily refresh the access_token when serving
   * `/secrets/user` when it is expired (TER-388). The backend is the ONLY owner
   * of the refresh_token (rotation-safe); containers never refresh on their
   * own. If it is not passed, the lazy refresh is skipped (legacy behavior).
   */
  mcaOAuth?: McaOAuth;
  /**
   * Channel owner resolver — used for Layer 2 of the isolation
   * (TER-358). When an MCA calls `createChannelSubscription` with a
   * `body.channelId` different from the callback token's `ctx.channelId`, we verify
   * that `channel.userId === ctx.userId`. If the callback is not passed, the check
   * stays disabled (warn). In production this callback is REQUIRED.
   */
  getChannelOwnerUserIdFn?: (channelId: string) => Promise<string | null>;
  /**
   * Callback to invalidate the in-memory tool executor cache for an agent.
   * When provided, grant/revoke access operations trigger an immediate hot-reload
   * so active conversations pick up the change without a backend restart.
   */
  invalidateToolCache?: (agentId: string) => Promise<void>;
  /**
   * Base path for Agent Apps object storage (used by CallbackHandlers for
   * filesystem objects). Defaults to config.agentApps.objectStoragePath.
   * Required for /agent-apps/objects/* and /agent-apps/volume/* callbacks.
   */
  objectStoragePath?: string;
  /**
   * The apps asked to a person: show-app-auth makes a request (PREQ-REQ-10).
   * Read when it runs, because it is created after these routes.
   */
  appRequests?: () => AppRequestService | undefined;
  /**
   * Agent secret tools (docs/specs/20261031_agent-secret-tools.md): used by
   * set-app-secret's post-write redaction sweep over the calling channel.
   * Optional — without it the sweep is skipped (the credential write still
   * succeeds; the agent can run redact-by-value standalone).
   */
  channelManager?: import('../services/channel-manager').ChannelManager;
}

interface McaCallbackContext {
  channelId: string;
  appId?: string;
  mcaId?: string;
  userId?: string;
  /**
   * The member who installed the authenticated app: the user its credentials
   * are stored under, whoever uses it.
   * @spec MUW-REQ-29
   */
  credentialUserId?: string;
  /** Workspace the authenticated app is installed in (its ownerId). */
  workspaceId?: string;
  /** User whose tool call opened this callback, from a backend-issued call grant. */
  callerUserId?: string;
  /** Agent whose tool call opened this callback, from the same call grant. */
  callerAgentId?: string;
  /**
   * Conversation channel the tool call originated from, from the same call
   * grant. ctx.channelId is the grant id (rewritten to appId) after grant
   * resolution — this field preserves the REAL ch_* channel so channel-scoped
   * work (e.g. the set-app-secret redaction sweep) can target the conversation
   * the secret was shared in.
   */
  callerChannelId?: string;
  /** Workspace and message of the tool call, from the same call grant. */
  callerWorkspaceId?: string;
  callerMessageId?: string;
  path: string;
}

// ============================================================================
// HELPERS
// ============================================================================

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  // No CORS header (L4): /mca/callback/* is a server-to-server endpoint called
  // only by MCA containers via the SDK, never by a browser. A wildcard ACAO here
  // is unnecessary attack surface.
  res.writeHead(status, {
    'Content-Type': 'application/json',
  });
  res.end(JSON.stringify(data));
}

async function parseBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk.toString()));
    req.on('end', () => {
      try {
        resolve(body ? (JSON.parse(body) as T) : ({} as T));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Parse URL to extract context and path parameters
 * URL format: /mca/callback/:channelId/:path
 */
function parseCallbackUrl(url: string): McaCallbackContext | null {
  const match = url.match(/^\/mca\/callback\/([^/]+)\/(.+)$/);
  if (!match) return null;

  return {
    channelId: match[1],
    path: '/' + match[2],
  };
}

/**
 * Authenticate an MCA → backend callback via the per-container callback token (A6).
 *
 * The SDK (`mca-sdk/backend-client.ts`) sends `Authorization: Bearer <token>` +
 * `X-App-Id` + `X-Mca-Id` on EVERY callback. The token was registered at spawn
 * time against the container key (the appId in per-app mode, the mcaId in shared
 * mode). Identity is derived from the VERIFIED key — never from the X-App-Id /
 * X-Mca-Id headers, which any caller could forge.
 *
 * Returns the verified container key, the trusted mcaId, and the raw header appId
 * (still to be re-validated against mcaId by the caller), or null when the token
 * is missing/invalid (→ 401).
 */
export function authenticateCallback(
  req: IncomingMessage,
  containerManager: McaContainerManager,
): { verifiedKey: string; mcaId: string; headerAppId?: string } | null {
  const authHeader = req.headers['authorization'];
  const bearerToken =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!bearerToken) return null;

  const headerAppId = req.headers['x-app-id'] as string | undefined;
  const headerMcaId = req.headers['x-mca-id'] as string | undefined;
  // Try the appId first (per-app, more specific), then the mcaId (shared mode).
  const candidateKeys = [headerAppId, headerMcaId].filter(Boolean) as string[];
  const verifiedKey = candidateKeys.find((key) => containerManager.verifyCallbackToken(key, bearerToken));
  if (!verifiedKey) return null;

  // Resolve the trusted mcaId from the verified key. Containers resolve via
  // getInfo (ContainerInfo.mcaId); stdio MCAs register their token through
  // registerCallbackToken and have NO ContainerInfo, so getCallbackTokenMcaId
  // falls back to the registration map. Optional-call keeps older structural
  // fakes (tests) working — they only implement verifyCallbackToken/getInfo.
  const mcaId =
    containerManager.getCallbackTokenMcaId?.(verifiedKey) ??
    containerManager.getInfo(verifiedKey)?.mcaId ??
    verifiedKey;
  return { verifiedKey, mcaId, headerAppId };
}

export interface CallbackInstallation {
  appId?: string;
  app?: Record<string, any>;
  workspaceId?: string;
  refused?: string;
}

/**
 * The installation a verified callback token may act for, decided by the
 * server and never by a header or the body. A per-app token (keyed by its
 * appId) acts only for that installation, and naming another in X-App-Id is
 * refused. A token shared by every installation of an MCA acts for none
 * unless the URL carries a call grant the backend issued for one of them.
 * The workspace is the installation's own, and only when it exists.
 */
export async function resolveCallbackInstallation(
  db: Db,
  auth: { verifiedKey: string; mcaId: string; headerAppId?: string },
  channelId?: string,
): Promise<CallbackInstallation> {
  const perApp = auth.verifiedKey !== auth.mcaId;
  if (perApp && auth.headerAppId && auth.headerAppId !== auth.verifiedKey) {
    return { refused: 'Callback token does not belong to this installation' };
  }
  const appId = perApp
    ? auth.verifiedKey
    : isMcaCallGrantId(channelId)
      ? resolveMcaCallGrant(channelId)?.appId
      : undefined;
  if (!appId) return {};
  const app = await db.collection('apps').findOne({ appId });
  if (!app || app.mcaId !== auth.mcaId) return {};
  const workspace = typeof app.ownerId === 'string' && app.ownerId !== ''
    ? await db.collection('workspaces').findOne({ workspaceId: app.ownerId })
    : null;
  return { appId, app, workspaceId: workspace?.workspaceId };
}

/**
 * Extract path parameters from resource paths
 * e.g., /resources/agents/agent_123 -> { resource: 'agents', id: 'agent_123' }
 */
function parseResourcePath(path: string): {
  resource: string;
  id?: string;
  subResource?: string;
  subId?: string;
} | null {
  // /resources/:resource
  const simple = path.match(/^\/resources\/([^/]+)$/);
  if (simple) {
    return { resource: simple[1] };
  }

  // /resources/:resource/:id
  const withId = path.match(/^\/resources\/([^/]+)\/([^/]+)$/);
  if (withId) {
    return { resource: withId[1], id: withId[2] };
  }

  // /resources/:resource/:id/:subResource
  const withSub = path.match(/^\/resources\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (withSub) {
    return { resource: withSub[1], id: withSub[2], subResource: withSub[3] };
  }

  // /resources/:resource/:id/:subResource/:subId
  const withSubId = path.match(/^\/resources\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (withSubId) {
    return {
      resource: withSubId[1],
      id: withSubId[2],
      subResource: withSubId[3],
      subId: withSubId[4],
    };
  }

  return null;
}

// ============================================================================
// ROUTE HANDLERS
// ============================================================================

/**
 * Create MCA callback routes handler
 */
export function createMcaCallbackRoutes(cfg: McaCallbackRoutesConfig) {
  const { db, secretsManager, authManager, workspaceService, userService, volumeService, provisioningService, mcaService, mcaManager, pubSubService, mcaEventSubscriptionService, containerManager, mcaOAuth, invalidateToolCache, getChannelOwnerUserIdFn, appRequests, channelManager } = cfg;

  // Agent Apps CallbackHandlers — instantiated once for the lifetime of the
  // callback router. Handles /agent-apps/volume/*, /agent-apps/storage/*, and
  // /agent-apps/objects/* callbacks from the MCA SDK (ctx.volume, ctx.storage,
  // ctx.objects).
  const agentAppsHandlers = new CallbackHandlers({
    db,
    objectStoragePath: cfg.objectStoragePath ?? config.agentApps.objectStoragePath,
  });

  return async function handleMcaCallbackRoutes(
    req: IncomingMessage,
    res: ServerResponse,
    url: string,
  ): Promise<boolean> {
    log.info({ method: req.method, url: redactMcaCallGrants(url) }, 'Received request');

    // Only handle /mca/callback/* routes
    if (!url.startsWith('/mca/callback/')) {
      return false;
    }

    // CORS preflight — ACAO is set by the main request handler via
    // resolveAllowedOrigin(); only methods/headers need to be echoed here.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
        'Access-Control-Allow-Headers': 'Content-Type, X-App-Id, X-Mca-Id',
      });
      res.end();
      return true;
    }

    // Parse URL
    const ctx = parseCallbackUrl(url);
    log.info({ ctx: ctx && { ...ctx, channelId: redactMcaCallGrants(ctx.channelId) } }, 'Parsed context');
    if (!ctx) {
      sendJson(res, 400, { error: 'Invalid callback URL format' });
      return true;
    }

    // ------------------------------------------------------------------
    // Callback authentication (A6 — TER-724 / SEC-5)
    //
    // EVERY callback route — not just /secrets/* — must present the per-container
    // callback token. Identity (mcaId, appId, userId, channel) is derived from the
    // VERIFIED key, never from the forgeable X-App-Id / X-Mca-Id headers or the URL
    // channelId. Previously the non-secret routes (/resources, /data, /events,
    // /subscriptions) skipped token verification and trusted those headers, so any
    // caller that could reach /mca/callback/ could impersonate another tenant.
    // (Network-layer defence — binding to loopback, M1 — is handled in SEC-6.)
    // ------------------------------------------------------------------
    if (!containerManager) {
      // Fail closed — without the token registry we cannot authenticate callers.
      sendJson(res, 503, { error: 'Callback endpoint unavailable: container manager not configured' });
      return true;
    }
    const auth = authenticateCallback(req, containerManager);
    if (!auth) {
      console.warn(`[MCA Callback] Rejected unauthenticated request path=${ctx.path}`);
      sendJson(res, 401, { error: 'Invalid or missing MCA callback token' });
      return true;
    }
    // Marks activity: an authenticated call counts as "in use". The
    // containers with background work (e.g. the Gmail watcher) made periodic
    // polls without executing tools via the manager → they died of idle at 30 min.
    // touch() keeps them alive as long as they keep calling (TER-389).
    containerManager.touch(auth.verifiedKey);
    ctx.mcaId = auth.mcaId; // trusted: resolved from the verified container key

    const installation = await resolveCallbackInstallation(db, auth, ctx.channelId);
    if (installation.refused) {
      sendJson(res, 403, { error: installation.refused });
      return true;
    }
    if (installation.app) {
      const app = installation.app;
      ctx.appId = installation.appId;
      // MUW-REQ-29: the credentials of an installation are its installer's.
      if (typeof app.installedBy === 'string' && app.installedBy !== '') ctx.credentialUserId = app.installedBy;
      if (installation.workspaceId) {
        const workspace = await db.collection('workspaces').findOne({ workspaceId: installation.workspaceId });
        if (workspace?.ownerId) ctx.userId = workspace.ownerId;
        ctx.workspaceId = installation.workspaceId;
      }
    }

    if (isMcaCallGrantId(ctx.channelId)) {
      const grant = resolveMcaCallGrant(ctx.channelId);
      if (!grant || !ctx.appId || grant.appId !== ctx.appId) {
        sendJson(res, 403, { error: 'Call grant does not belong to this app' });
        return true;
      }
      ctx.callerUserId = grant.userId;
      if (grant.agentId) ctx.callerAgentId = grant.agentId;
      // Preserve the REAL conversation channel (ch_*) from the grant — the
      // set-app-secret sweep needs it (ctx.channelId becomes the appId here).
      if (grant.channelId) ctx.callerChannelId = grant.channelId;
      ctx.callerWorkspaceId = grant.workspaceId;
      ctx.callerMessageId = grant.messageId;
      ctx.channelId = ctx.appId;
    }

    // Bind the URL channelId to the authenticated user. We NEVER derive userId
    // FROM the channelId (the removed fallback was the A6 forgery vector). When a
    // userId is resolved, a channelId owned by someone else is rejected here; the
    // channel-scoped routes (/events, /subscriptions/channel) additionally require
    // a resolved userId of their own, so a valid token without X-App-Id cannot
    // reach them (fail closed rather than skip the binding).
    if (ctx.channelId && ctx.userId && getChannelOwnerUserIdFn) {
      const channelOwner = await getChannelOwnerUserIdFn(ctx.channelId);
      if (channelOwner && channelOwner !== ctx.userId) {
        console.warn(`[MCA Callback] Rejected channel ${ctx.channelId} not owned by user ${ctx.userId}`);
        sendJson(res, 403, { error: 'Channel does not belong to the authenticated MCA user' });
        return true;
      }
    }
    log.info({ mcaId: ctx.mcaId, appId: ctx.appId, userId: ctx.userId, path: ctx.path }, 'Authenticated');

    // Route to handler
    try {
      // Check for resource paths first
      if (ctx.path.startsWith('/resources/')) {
        return await handleResourceRoute(req, res, ctx, db, workspaceService, userService, volumeService, provisioningService, mcaService, mcaManager ?? null, pubSubService, mcaOAuth, invalidateToolCache, appRequests?.(), channelManager, authManager);
      }

      // Check for data storage paths
      if (ctx.path.startsWith('/data/')) {
        return await handleDataRoute(req, res, ctx, db);
      }

      // ----------------------------------------------------------------
      // Agent Apps callbacks: /agent-apps/volume/*, /agent-apps/storage/*,
      // /agent-apps/objects/*
      //
      // The MCA SDK (BackendClient) sends these as HTTP callbacks when an
      // agent uses ctx.volume, ctx.storage, or ctx.objects. The path maps
      // to a CallbackRequest type via AGENT_APPS_CALLBACK_ROUTES, and the
      // CallbackHandlers execute the actual operation (filesystem, MongoDB,
      // object storage).
      // ----------------------------------------------------------------
      if (ctx.path.startsWith('/agent-apps/')) {
        const callbackType = AGENT_APPS_CALLBACK_ROUTES[ctx.path];
        if (!callbackType) {
          sendJson(res, 404, { error: 'Unknown agent-apps callback', path: ctx.path });
          return true;
        }

        // F1 (SEC-2): the installation and the Volume's Workspace come from the
        // token's app record, never from the body.
        if (!ctx.appId) {
          sendJson(res, 403, { success: false, error: 'No installation scope for token' });
          return true;
        }
        if (ctx.path.startsWith('/agent-apps/volume/') && !ctx.workspaceId) {
          sendJson(res, 403, { success: false, error: 'No workspace scope for token' });
          return true;
        }
        const body = await parseBody<Record<string, unknown>>(req);
        body.installationId = ctx.appId;
        body.workspaceId = ctx.workspaceId;

        const request = { ...body, type: callbackType };
        const result = await agentAppsHandlers.handle(request as any);
        sendJson(res, 200, result);
        return true;
      }

      // ----------------------------------------------------------------
      // MCA actions: /actions/<capability>/<action>
      //
      // Datastore-isolation (P1b): named, validated backend actions so MCAs
      // never hold a datastore connection. The capability is bound to one
      // mcaId; identity comes from the verified token (ctx), never the body.
      // ----------------------------------------------------------------
      if (ctx.path.startsWith('/actions/')) {
        if (!ctx.mcaId) {
          sendJson(res, 401, { error: 'No verified MCA identity for action call' });
          return true;
        }
        const body = await parseBody<Record<string, unknown>>(req);
        const result = await handleMcaAction(
          {
            mcaId: ctx.mcaId,
            appId: ctx.appId,
            userId: ctx.userId,
            channelId: ctx.channelId,
            ...(ctx.callerUserId
              ? {
                  caller: {
                    userId: ctx.callerUserId,
                    agentId: ctx.callerAgentId,
                    channelId: ctx.callerChannelId,
                    workspaceId: ctx.callerWorkspaceId,
                    messageId: ctx.callerMessageId,
                  },
                }
              : {}),
          },
          db,
          ctx.path.slice('/actions/'.length),
          body ?? {},
        );
        sendJson(res, result.status, result.body);
        return true;
      }

      // Other routes
      switch (ctx.path) {
        // Layer 2: Events
        case '/events':
          return await handleEmitEvent(req, res, ctx, db, mcaEventSubscriptionService);

        // Layer 2: Subscriptions
        case '/subscriptions/channel':
          return await handleChannelSubscription(req, res, ctx, mcaEventSubscriptionService, getChannelOwnerUserIdFn);

        // Layer 5: Auth
        case '/secrets/system':
          return await handleGetSystemSecrets(req, res, ctx, secretsManager, containerManager);
        case '/secrets/user':
          return await handleGetUserSecrets(req, res, ctx, authManager, mcaOAuth, containerManager, mcaService);
        case '/secrets/user/update':
          return await handleUpdateUserSecrets(req, res, ctx, authManager, mcaService);
        case '/auth/error':
          return await handleAuthError(req, res, ctx);

        // Email notification (via Resend)
        case '/email/send':
          return await handleEmailSend(req, res, ctx, db, secretsManager);

        // Agent mailbox lazy safety-net (tn_PcquTN30AawbK8uE): an email MCA
        // tool call that finds no resolvable mailbox asks the backend to
        // provision/retry it here (covers pre-deploy grants and pending
        // Stalwart failures), then retries the tool.
        case '/mailbox/provision':
          return await handleMailboxProvision(req, res, ctx, db);

        // Lifecycle
        case '/health':
          return await handleHealthReport(req, res, ctx);


        default:
          sendJson(res, 404, { error: 'Unknown callback endpoint', path: ctx.path });
          return true;
      }
    } catch (error) {
      console.error('[MCA Callback] Error:', error);
      sendJson(res, 500, {
        error: 'Internal error',
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      return true;
    }
  };
}

// ============================================================================
// DATA STORAGE ROUTING
// ============================================================================

/**
 * Handle MCA data storage requests
 * Path format: /data/:key or /data/:key/:scope
 */
async function handleDataRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  db: Db,
): Promise<boolean> {
  // Parse the key from path: /data/:key
  const match = ctx.path.match(/^\/data\/([^/]+)(?:\/([^/]+))?$/);
  if (!match) {
    sendJson(res, 400, { error: 'Invalid data path format. Use /data/:key' });
    return true;
  }

  const key = match[1];
  const explicitScope = match[2]; // Optional explicit scope

  if (!ctx.appId) {
    sendJson(res, 401, { error: 'App ID required for data storage' });
    return true;
  }

  const body = await parseBody<{
    action?: 'get' | 'set' | 'delete' | 'list';
    value?: any;
    scope?: string;
  }>(req);

  // Determine scope: explicit > body > userId
  const scope = explicitScope || body.scope || ctx.userId;
  if (!scope) {
    sendJson(res, 400, { error: 'Scope required (workspaceId or userId)' });
    return true;
  }

  const collection = db.collection('mca_data');
  const action = body.action || 'get';

  log.info({ action, key, scope, appId: ctx.appId }, 'MCA data operation');

  try {
    switch (action) {
      case 'get': {
        const doc = await collection.findOne({
          appId: ctx.appId,
          scope,
          key,
        });
        sendJson(res, 200, {
          success: true,
          key,
          scope,
          value: doc?.value ?? null,
          exists: !!doc,
        });
        break;
      }

      case 'set': {
        if (body.value === undefined) {
          sendJson(res, 400, { error: 'Value required for set action' });
          return true;
        }
        await collection.updateOne(
          { appId: ctx.appId, scope, key },
          {
            $set: {
              value: body.value,
              updatedAt: new Date().toISOString(),
            },
            $setOnInsert: {
              appId: ctx.appId,
              scope,
              key,
              ...(ctx.workspaceId ? { workspaceId: ctx.workspaceId } : {}),
              createdAt: new Date().toISOString(),
            },
          },
          { upsert: true },
        );
        sendJson(res, 200, { success: true, key, scope });
        break;
      }

      case 'delete': {
        const result = await collection.deleteOne({
          appId: ctx.appId,
          scope,
          key,
        });
        sendJson(res, 200, {
          success: true,
          key,
          scope,
          deleted: result.deletedCount > 0,
        });
        break;
      }

      case 'list': {
        // List all keys for this app+scope
        const docs = await collection
          .find({ appId: ctx.appId, scope })
          .project({ key: 1, updatedAt: 1 })
          .toArray();
        sendJson(res, 200, {
          success: true,
          scope,
          keys: docs.map((d) => ({ key: d.key, updatedAt: d.updatedAt })),
        });
        break;
      }

      default:
        sendJson(res, 400, { error: `Unknown action: ${action}` });
    }
  } catch (error) {
    console.error('[MCA Data] Error:', error);
    sendJson(res, 500, {
      error: 'Data operation failed',
      message: error instanceof Error ? error.message : 'Unknown error',
    });
  }

  return true;
}

// ============================================================================
// RESOURCE ROUTING
// ============================================================================

async function handleResourceRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  db: Db,
  workspaceService: any,
  userService: UserService,
  volumeService: any,
  provisioningService: AgentProvisioningService,
  mcaService: McaService,
  mcaManager: McaManager | null,
  pubSubService: PubSubService,
  mcaOAuth?: McaOAuth,
  invalidateToolCache?: (agentId: string) => Promise<void>,
  appRequests?: AppRequestService,
  channelManager?: import('../services/channel-manager').ChannelManager,
  authManager?: AuthManager,
): Promise<boolean> {
  log.info({ path: ctx.path }, 'handleResourceRoute called');

  if (!ctx.userId) {
    sendJson(res, 401, { error: 'User not authenticated' });
    return true;
  }

  // The person in the conversation, not the owner of the app's workspace (AWSCOPE-REQ-4).
  const userId = ctx.callerUserId ?? ctx.userId;
  const resourceCtx: resources.ResourceContext = {
    userId,
    channelId: ctx.channelId,
    appId: ctx.appId,
    mcaManager: mcaManager ?? null,
    // Real ch_* conversation channel in grant mode (ctx.channelId = appId there)
    ...(ctx.callerChannelId ? { callerChannelId: ctx.callerChannelId } : {}),
  };

  const parsed = parseResourcePath(ctx.path);
  log.info({ parsed }, 'Parsed resource path');
  if (!parsed) {
    sendJson(res, 404, { error: 'Invalid resource path', path: ctx.path });
    return true;
  }

  const { resource, id, subResource, subId } = parsed;
  const method = req.method || 'POST';

  // Parse body once at the beginning
  let body: any = {};
  try {
    body = await parseBody<any>(req);
    log.debug({ body }, 'Body parsed');
  } catch (e) {
    log.error({ err: e }, 'Body parse error');
  }

  // An agent of a workspace reaches its own workspace only (AWSCOPE-REQ-3).
  let onlyWorkspaceId: string | null;
  try {
    const scope = await resolveAgentScope(db, {
      userId,
      agentId: ctx.callerAgentId,
      appWorkspaceId: ctx.workspaceId,
    });
    onlyWorkspaceId = scope.onlyWorkspaceId;
    body = await scopeResourceCall(db, scope, parsed, body);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.warn({ agentId: ctx.callerAgentId, path: ctx.path }, message);
    sendJson(res, 403, { error: message, ...(err instanceof AgentScopeError ? { code: err.code } : {}) });
    return true;
  }

  // Route based on resource type and method
  switch (resource) {
    // ========== AGENTS ==========
    case 'agents':
      if (!id) {
        // /resources/agents
        if (method === 'POST') {
          if (body.action === 'list' || !body.action) {
            await resources.handleAgentList(res, resourceCtx, db, body, onlyWorkspaceId);
          } else if (body.action === 'create') {
            await resources.handleAgentCreate(res, resourceCtx, db, body, provisioningService, pubSubService);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && !subResource) {
        // /resources/agents/:id
        if (method === 'POST') {
          if (body.action === 'get' || !body.action) {
            await resources.handleAgentGet(res, resourceCtx, db, id);
          } else if (body.action === 'update') {
            await resources.handleAgentUpdate(res, resourceCtx, db, id, body, pubSubService);
          } else if (body.action === 'delete') {
            await resources.handleAgentDelete(res, resourceCtx, db, id);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && subResource === 'apps') {
        // /resources/agents/:id/apps
        await resources.handleAgentAppsList(res, resourceCtx, db, id);
      } else if (id && subResource === 'providers' && !subId) {
        // /resources/agents/:id/providers — get (2-level model read) / set (pin-only)
        if (body.action === 'get' || !body.action) {
          await resources.handleAgentProvidersGet(res, resourceCtx, db, id);
        } else if (body.action === 'set') {
          await resources.handleAgentProvidersSet(res, resourceCtx, db, id, body, pubSubService);
        } else {
          sendJson(res, 400, { error: 'Invalid action' });
        }
      } else if (id && subResource === 'model') {
        // /resources/agents/:id/model — atomic model pin (set) / System Default (reset)
        if (body.action === 'set') {
          await resources.handleAgentModelSet(res, resourceCtx, db, id, body, pubSubService);
        } else if (body.action === 'reset') {
          await resources.handleAgentModelReset(res, resourceCtx, db, id, body, pubSubService);
        } else {
          sendJson(res, 400, { error: 'Invalid action' });
        }
      } else {
        sendJson(res, 404, { error: 'Invalid agent resource path' });
      }
      break;

    // ========== WORKSPACES ==========
    case 'workspaces':
      if (!id) {
        // /resources/workspaces
        if (method === 'POST') {
          if (body.action === 'list' || !body.action) {
            await resources.handleWorkspaceList(res, resourceCtx, db, onlyWorkspaceId);
          } else if (body.action === 'create') {
            await resources.handleWorkspaceCreate(res, resourceCtx, db, workspaceService, body);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && !subResource) {
        // /resources/workspaces/:id
        if (method === 'POST') {
          if (body.action === 'get' || !body.action) {
            await resources.handleWorkspaceGet(res, resourceCtx, db, id);
          } else if (body.action === 'update') {
            await resources.handleWorkspaceUpdate(res, resourceCtx, db, id, body);
          } else if (body.action === 'archive') {
            await resources.handleWorkspaceArchive(res, resourceCtx, db, id);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && subResource === 'members' && !subId) {
        // /resources/workspaces/:id/members
        await resources.handleWorkspaceMemberAdd(res, resourceCtx, db, id, body, workspaceService, userService);
      } else if (id && subResource === 'members' && subId) {
        // /resources/workspaces/:id/members/:userId
        if (body.action === 'remove') {
          await resources.handleWorkspaceMemberRemove(res, resourceCtx, db, id, subId);
        } else if (body.action === 'update') {
          await resources.handleWorkspaceMemberUpdate(res, resourceCtx, db, id, subId, body);
        } else {
          sendJson(res, 400, { error: 'Invalid action' });
        }
      } else if (id && subResource === 'apps') {
        // /resources/workspaces/:id/apps
        await resources.handleWorkspaceAppList(res, resourceCtx, db, { workspaceId: id });
      } else if (id && subResource === 'agents') {
        // /resources/workspaces/:id/agents
        await resources.handleAgentList(res, resourceCtx, db, { workspaceId: id }, onlyWorkspaceId);
      } else {
        sendJson(res, 404, { error: 'Invalid workspace resource path' });
      }
      break;

    // ========== APPS ==========
    case 'apps':
      if (!id) {
        // /resources/apps
        if (method === 'POST') {
          if (body.action === 'install') {
            await resources.handleAppInstall(res, resourceCtx, db, body, mcaService, pubSubService);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && !subResource) {
        // /resources/apps/:id
        if (method === 'POST') {
          if (body.action === 'get' || !body.action) {
            await resources.handleAppGet(res, resourceCtx, db, id);
          } else if (body.action === 'uninstall') {
            await resources.handleAppUninstall(res, resourceCtx, db, id);
          } else if (body.action === 'rename') {
            await resources.handleAppRename(res, resourceCtx, db, id, body);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else if (id && subResource === 'access') {
        // /resources/apps/:id/access
        await resources.handleAppAccessList(res, resourceCtx, db, id);
      } else if (id && subResource === 'permissions') {
        // /resources/apps/:id/permissions
        if (body.action === 'set') {
          await resources.handleAppPermissionsSet(res, resourceCtx, db, id, body);
        } else {
          await resources.handleAppPermissionsGet(res, resourceCtx, db, id);
        }
      } else if (id && subResource === 'auth') {
        // /resources/apps/:id/auth — check auth status (agent-only read) or
        // show the auth widget to the user (inline in chat, default action)
        if (body.action === 'check') {
          await resources.handleAppCheckAuth(res, resourceCtx, db, id, mcaOAuth);
        } else {
          await resources.handleAppShowAuth(res, { ...resourceCtx, callerAgentId: ctx.callerAgentId }, db, id, mcaOAuth, appRequests);
        }
      } else if (id && subResource === 'secrets') {
        // /resources/apps/:id/secrets — agent secret tools
        // (docs/specs/20261031_agent-secret-tools.md). set-app-secret is
        // alwaysAsk at the TOOL layer, so by the time this runs the user has
        // confirmed the write. get-app-secret returns a masked preview only.
        if (body.action === 'set') {
          await resources.handleAppSetSecret(
            res,
            resourceCtx,
            db,
            id,
            body,
            mcaOAuth,
            channelManager,
            body.agentId,
          );
        } else if (body.action === 'get') {
          await resources.handleAppGetSecret(res, resourceCtx, db, id, body, mcaOAuth);
        } else if (body.action === 'copy') {
          // copy-app-auth (tn_aGVdSrVwIJi9mfvc) — URL id is the TARGET app,
          // body.sourceAppId the origin. alwaysAsk at the TOOL layer.
          await resources.handleAppCopyAuth(
            res,
            resourceCtx,
            db,
            id,
            body,
            authManager,
            mcaOAuth,
          );
        } else {
          sendJson(res, 400, { error: "Invalid action — use 'set', 'get' or 'copy'" });
        }
      } else {
        sendJson(res, 404, { error: 'Invalid app resource path' });
      }
      break;

    // ========== CATALOG ==========
    case 'catalog':
      await resources.handleCatalogList(res, resourceCtx, db, body);
      break;

    // ========== ACCESS CONTROL ==========
    case 'access':
      if (!id) {
        // /resources/access - grant
        await resources.handleAccessGrant(res, resourceCtx, db, body, invalidateToolCache);
      } else if (id && subResource) {
        // /resources/access/:agentId/:appId - revoke
        await resources.handleAccessRevoke(res, resourceCtx, db, id, subResource, invalidateToolCache);
      } else {
        sendJson(res, 404, { error: 'Invalid access resource path' });
      }
      break;

    // ========== PROVIDERS ==========
    case 'providers':
      if (!id) {
        // /resources/providers
        if (method === 'POST') {
          if (body.action === 'list' || !body.action) {
            await resources.handleProviderList(res, resourceCtx, db);
          } else {
            sendJson(res, 400, { error: 'Invalid action' });
          }
        } else {
          sendJson(res, 405, { error: 'Method not allowed' });
        }
      } else {
        sendJson(res, 404, { error: 'Invalid provider resource path' });
      }
      break;

    // ========== SKILLS ==========
    case 'skills':
      if (!id) {
        // /resources/skills
        if (body.action === 'list' || (!body.action && !subResource)) {
          await resources.handleSkillList(res, resourceCtx, db, body);
        } else if (body.action === 'create') {
          await resources.handleSkillCreate(res, resourceCtx, db, body);
        } else {
          sendJson(res, 400, { error: 'Invalid action' });
        }
      } else if (id === 'access' && !subResource) {
        // /resources/skills/access — grant
        await resources.handleSkillGrantAccess(res, resourceCtx, db, body);
      } else if (id === 'access' && subResource && !subId) {
        // /resources/skills/access/:agentId/:skillId — revoke (subResource = agentId, subId = skillId)
        // Note: path is /resources/skills/access/:agentId/:skillId → resource=skills, id=access, subResource=agentId, subId=skillId
        sendJson(res, 400, { error: 'Missing skillId in path' });
      } else if (id === 'access' && subResource && subId) {
        // /resources/skills/access/:agentId/:skillId
        if (body.action === 'revoke') {
          await resources.handleSkillRevokeAccess(res, resourceCtx, db, subResource, subId);
        } else if (body.action === 'set-enabled') {
          await resources.handleSkillSetEnabled(res, resourceCtx, db, subResource, subId, body);
        } else {
          sendJson(res, 400, { error: 'Invalid action for skill access' });
        }
      } else if (id === 'agent' && subResource) {
        // /resources/skills/agent/:agentId
        await resources.handleSkillGetAgentSkills(res, resourceCtx, db, subResource);
      } else if (id && !subResource) {
        // /resources/skills/:skillId
        if (body.action === 'update') {
          await resources.handleSkillUpdate(res, resourceCtx, db, id, body);
        } else if (body.action === 'delete') {
          await resources.handleSkillDelete(res, resourceCtx, db, id);
        } else {
          sendJson(res, 400, { error: 'Invalid action' });
        }
      } else {
        sendJson(res, 404, { error: 'Invalid skill resource path' });
      }
      break;

    default:
      sendJson(res, 404, { error: 'Unknown resource type', resource });
  }

  return true;
}

// ============================================================================
// LAYER 2: EVENTS
// ============================================================================

async function handleEmitEvent(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  db: Db,
  mcaEventSubscriptionService?: MCAEventSubscriptionService,
): Promise<boolean> {
  // Channel-scoped route: require a token-derived userId, symmetric with
  // /subscriptions/channel. Without it the central channelId→owner binding is
  // skipped, so a valid-token container that omits X-App-Id could otherwise emit
  // events into any user's channel (A6). Fail closed.
  if (!ctx.userId) {
    sendJson(res, 401, { error: 'User not authenticated' });
    return true;
  }

  const body = await parseBody<EmitEventRequest>(req);

  log.info({ appId: ctx.appId, event: body.event, channelId: ctx.channelId }, 'Event received');

  if (body.event) void warnOnCatalogDrift(db, ctx.appId, body.event, (body.payload ?? {}) as Record<string, unknown>);

  if (mcaEventSubscriptionService && body.event) {
    await mcaEventSubscriptionService.dispatch({
      topic: body.event,
      payload: {
        ...(body.payload ?? {}),
        // The envelope: stamped by the backend from the verified identity so
        // an emitter can never claim another channel, app or workspace.
        // Subscribers (channel/agent subscriptions, flows, Automate) scope on it.
        channelId: ctx.channelId,
        appId: ctx.appId,
        workspaceId: ctx.workspaceId,
        occurredAt: new Date().toISOString(),
      },
    });
  }

  const response: EmitEventResponse = {
    delivered: true,
    recipientCount: 0,
  };

  sendJson(res, 200, response);
  return true;
}

// ============================================================================
// LAYER 2: SUBSCRIPTIONS
// ============================================================================

/**
 * Handle MCA channel subscription management.
 * Allows MCAs to create or delete subscriptions_channel entries on behalf of a channel.
 *
 * POST /subscriptions/channel
 * Body: { action: 'create' | 'delete', topic, channelId, rules?, mode?, subscriptionId? }
 */
async function handleChannelSubscription(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  mcaEventSubscriptionService?: MCAEventSubscriptionService,
  getChannelOwnerUserIdFn?: (channelId: string) => Promise<string | null>,
): Promise<boolean> {
  if (!mcaEventSubscriptionService) {
    sendJson(res, 503, { error: 'MCAEventSubscriptionService not available' });
    return true;
  }

  const body = await parseBody<{
    action: 'create' | 'delete' | 'delete-by-topic';
    topic?: string;
    channelId?: string;
    rules?: Rules;
    mode?: 'notify' | 'wake';
    subscriptionId?: string;
    // Voice events (P1+P2, docs/specs/20261018_voice-events.md §3.4/§3.5):
    // one-time subscriptions auto-delete after the first matched dispatch.
    // Optional, default false — same backward-compatible semantics as the model.
    oneTime?: boolean;
  }>(req);

  log.info({ appId: ctx.appId, action: body.action, topic: body.topic, channelId: body.channelId ?? ctx.channelId, mode: body.mode }, 'Subscription action');

  /**
   * Layer 2 (TER-358): if the MCA asks to operate on a `body.channelId` that is NOT
   * the `ctx.channelId` of the callback token, verify that this channel
   * belongs to the token's user. Without this verification, an attacking MCA
   * could create subscriptions in other people's channels (audit vector C-1).
   *
   * When `body.channelId` matches `ctx.channelId`, the callback token
   * already guarantees ownership (token signature + channelId in the URL).
   */
  async function assertChannelOwnership(targetChannelId: string): Promise<true | { error: string }> {
    if (targetChannelId === ctx.channelId) return true;
    if (!ctx.userId) {
      return { error: 'Cannot verify cross-channel ownership: callback token has no userId.' };
    }
    if (!getChannelOwnerUserIdFn) {
      console.warn(
        `[MCA Callback] Capa 2 ownership check skipped (no resolver) for channel=${targetChannelId} app=${ctx.appId}. Configure getChannelOwnerUserIdFn in bootstrap.`,
      );
      return true;
    }
    const ownerUserId = await getChannelOwnerUserIdFn(targetChannelId);
    if (ownerUserId !== ctx.userId) {
      return {
        error: `Channel ${targetChannelId} does not belong to user ${ctx.userId} (owner=${ownerUserId}).`,
      };
    }
    return true;
  }

  if (body.action === 'create') {
    if (!body.topic || !body.mode) {
      sendJson(res, 400, { error: 'Missing required fields: topic, mode' });
      return true;
    }
    const targetChannelId = body.channelId ?? ctx.channelId;
    const ownership = await assertChannelOwnership(targetChannelId);
    if (ownership !== true) {
      sendJson(res, 403, { error: `[FORBIDDEN] ${ownership.error}` });
      return true;
    }
    const sub = await mcaEventSubscriptionService.createChannelSubscription({
      topic: body.topic,
      channelId: targetChannelId,
      rules: body.rules ?? [],
      mode: body.mode,
      oneTime: body.oneTime === true,
    });
    sendJson(res, 200, { success: true, subscription: sub });
  } else if (body.action === 'delete') {
    if (!body.subscriptionId) {
      sendJson(res, 400, { error: 'Missing required field: subscriptionId' });
      return true;
    }
    const deleted = await mcaEventSubscriptionService.deleteChannelSubscription(body.subscriptionId);
    sendJson(res, 200, { success: true, deleted });
  } else if (body.action === 'delete-by-topic') {
    if (!body.topic) {
      sendJson(res, 400, { error: 'Missing required field: topic' });
      return true;
    }
    const targetChannelId = body.channelId ?? ctx.channelId;
    const ownership = await assertChannelOwnership(targetChannelId);
    if (ownership !== true) {
      sendJson(res, 403, { error: `[FORBIDDEN] ${ownership.error}` });
      return true;
    }
    const count = await mcaEventSubscriptionService.deleteChannelSubscriptionsByTopicAndChannel(
      body.topic,
      targetChannelId,
    );
    sendJson(res, 200, { success: true, deletedCount: count });
  } else {
    sendJson(res, 400, { error: 'Invalid action. Use: create | delete | delete-by-topic' });
  }

  return true;
}

// ============================================================================
// LAYER 5: AUTH
// ============================================================================

async function handleGetSystemSecrets(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  secretsManager: SecretsManager,
  containerManager?: McaContainerManager,
): Promise<boolean> {
  const body = await parseBody<GetSystemSecretsRequest>(req);

  // In per-app mode the verifiedKey (stored in ctx.mcaId) is the appId, not the
  // mcaId. Resolve it to the real mcaId via the container manager so we can look
  // up the correct .secrets/mcas/<mcaId>/credentials.json file.
  const resolvedMcaId = resolveMcaIdForCallback(ctx, containerManager);

  log.info({ appId: ctx.appId, mcaId: ctx.mcaId, resolvedMcaId, keys: body.keys }, 'System secrets request');

  // Get secrets from SecretsManager (reads fresh from .secrets/mcas/<mcaId>/credentials.json)
  // @fixme nira - 2026.10.18 : use getMcaFresh so credentials created/edited after
  // backend boot are visible without restart (was secretsManager.mca which reads cache)
  let secrets: Record<string, string> | null = null;

  if (resolvedMcaId) {
    const mcaSecrets = secretsManager.getMcaFresh(resolvedMcaId);

    if (mcaSecrets) {
      // Filter by requested keys if specified
      if (body.keys && body.keys.length > 0) {
        secrets = {};
        for (const key of body.keys) {
          if (key in mcaSecrets) {
            secrets[key] = String(mcaSecrets[key]);
          }
        }
        if (Object.keys(secrets).length === 0) {
          secrets = null;
        }
      } else {
        // Return all secrets (convert to string values)
        secrets = {};
        for (const [key, value] of Object.entries(mcaSecrets)) {
          secrets[key] = String(value);
        }
      }
    }
  }

  const response: GetSystemSecretsResponse = { secrets };

  sendJson(res, 200, response);
  return true;
}

/**
 * Resolves the real mcaId from the callback context. In per-app mode
 * `ctx.mcaId` is the appId (`app_…`); we resolve it via the container manager to
 * obtain the catalog mcaId. Shared by `/secrets/system` and `/secrets/user`.
 */
function resolveMcaIdForCallback(
  ctx: McaCallbackContext,
  containerManager?: McaContainerManager,
): string | undefined {
  let resolvedMcaId = ctx.mcaId;
  if (resolvedMcaId && resolvedMcaId.startsWith('app_') && containerManager) {
    const info = containerManager.getInfo(resolvedMcaId);
    if (info?.mcaId) resolvedMcaId = info.mcaId;
  }
  return resolvedMcaId;
}

/** Margin to refresh before the access_token expires (5 min). */
const OAUTH_REFRESH_SKEW_MS = 5 * 60 * 1000;

/**
 * Parses `EXPIRY_DATE` to epoch ms. The backend persists it as an ISO string
 * (`mca-oauth.ts`), but we tolerate a numeric epoch ms for robustness against
 * legacy credentials. Returns null if it cannot be determined.
 */
export function parseExpiryToMs(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw).trim();
  if (!s) return null;
  const asNum = Number(s);
  if (Number.isFinite(asNum) && asNum > 1e12) return asNum; // epoch ms
  const parsed = Date.parse(s); // ISO
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Should the OAuth access_token be refreshed? Only if there is a refresh_token and the
 * known expiry is past or at <5 min. Without a parseable EXPIRY_DATE we do not
 * force a refresh (it is not an OAuth MCA, or we do not know when it expires).
 */
export function shouldRefreshOAuthToken(credentials: Record<string, unknown>): boolean {
  if (!credentials.REFRESH_TOKEN) return false;
  const expiry = parseExpiryToMs(credentials.EXPIRY_DATE);
  if (expiry === null) return false;
  return expiry <= Date.now() + OAUTH_REFRESH_SKEW_MS;
}

/**
 * The user whose stored credentials answer a user-secrets request: the member
 * who installed the app — never the workspace owner, and never whoever
 * happens to use the app.
 * @spec MUW-REQ-29
 */
function secretsOwnerUserId(ctx: McaCallbackContext): { userId?: string; error?: string } {
  return { userId: ctx.credentialUserId };
}

// ============================================================================
// AGENT MAILBOX LAZY PROVISIONING (tn_PcquTN30AawbK8uE)
// ============================================================================

interface MailboxProvisionRequest {
  agentId?: string;
  preferredName?: string;
}

interface MailboxProvisionResponse {
  provisioned: boolean;
  address?: string;
  status?: 'active' | 'pending' | 'renamed';
  reason?: string;
}

/**
 * POST /mca/callback/:appId/mailbox/provision { agentId }
 *
 * Lazy safety-net for the agent-mailbox lifecycle: the email MCA calls this
 * when a personal tool finds no resolvable mailbox (pre-deploy grant, or a
 * provisioning that failed against Stalwart and stayed pending). Idempotent
 * — an existing active mailbox is returned as-is. Only allowed for the
 * email MCA itself.
 */
async function handleMailboxProvision(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  db: Db,
): Promise<boolean> {
  const caller = await db.collection('mca_catalog').findOne(
    { mcaId: ctx.mcaId },
    { projection: { onGrant: 1 } },
  );
  if (readGrantHook(caller?.onGrant) !== 'mailbox') {
    sendJson(res, 403, { error: 'Mailbox provisioning is only available to an app whose manifest onGrant is mailbox' });
    return true;
  }

  const body = await parseBody<MailboxProvisionRequest>(req);
  const agentId = body.agentId?.trim();
  if (!agentId) {
    const response: MailboxProvisionResponse = { provisioned: false, reason: 'agentId is required' };
    sendJson(res, 400, response);
    return true;
  }

  const agent = await db.collection('agents').findOne({ agentId });
  if (!agent) {
    const response: MailboxProvisionResponse = { provisioned: false, reason: `Agent ${agentId} not found` };
    sendJson(res, 404, response);
    return true;
  }

  // Only provision when the agent actually has the email app granted — the
  // grant IS the toggle; without it there is nothing to provision.
  const app = await db.collection('apps').findOne({ mcaId: ctx.mcaId });
  if (app) {
    const granted = await db.collection('agent_app_access').findOne({ agentId, appId: app.appId });
    if (!granted) {
      const response: MailboxProvisionResponse = {
        provisioned: false,
        reason: 'Agent does not have the email app granted (grant is the toggle)',
      };
      sendJson(res, 200, response);
      return true;
    }
  }

  try {
    const mailboxService = new AgentMailboxService(db);
    const result = await mailboxService.ensureMailbox(agent as unknown as AgentInstance, {
      preferredName: body.preferredName,
    });
    const response: MailboxProvisionResponse = {
      provisioned: result.status === 'active',
      address: result.address,
      status: result.status,
      ...(result.reason ? { reason: result.reason } : {}),
    };
    sendJson(res, 200, response);
  } catch (error) {
    const response: MailboxProvisionResponse = {
      provisioned: false,
      reason: error instanceof Error ? error.message : 'Provisioning failed',
    };
    sendJson(res, 500, response);
  }
  return true;
}

async function handleGetUserSecrets(
  req: IncomingMessage,
  res: ServerResponse,
  callbackCtx: McaCallbackContext,
  authManager: AuthManager,
  mcaOAuth?: McaOAuth,
  containerManager?: McaContainerManager,
  mcaService?: McaService,
): Promise<boolean> {
  const body = await parseBody<GetUserSecretsRequest>(req);

  const owner = secretsOwnerUserId(callbackCtx);
  const ctx: McaCallbackContext = { ...callbackCtx, userId: owner.userId };

  log.info({ appId: ctx.appId, keys: body.keys, channelId: ctx.channelId, userId: ctx.userId, callerUserId: ctx.callerUserId }, 'User secrets request');

  if (owner.error) {
    const response: GetUserSecretsResponse = { secrets: null, authenticated: false, error: owner.error };
    sendJson(res, 200, response);
    return true;
  }

  // Need both appId and userId
  if (!ctx.appId) {
    const response: GetUserSecretsResponse = {
      secrets: null,
      authenticated: false,
      error: 'No app ID provided',
    };
    sendJson(res, 200, response);
    return true;
  }

  if (!ctx.userId) {
    const response: GetUserSecretsResponse = {
      secrets: null,
      authenticated: false,
      error: 'No user ID available (the app has no installer on record)',
    };
    sendJson(res, 200, response);
    return true;
  }

  try {
    // Get decrypted credentials from AuthManager
    let credentials = await authManager.get(ctx.userId, ctx.appId);

    if (!credentials) {
      const response: GetUserSecretsResponse = {
        secrets: null,
        authenticated: false,
        error: 'No user credentials configured for this app',
      };
      sendJson(res, 200, response);
      return true;
    }

    // Lazy refresh of the OAuth access_token (TER-388). The backend is the only
    // owner of the refresh_token: if the token is expired (or at <5 min) and there is a
    // refresh_token, we refresh and persist it here, in a rotation-safe way,
    // before serving it. That way containers always receive a fresh token and
    // never refresh on their own (avoiding the double-owner antipattern that
    // invalidates Google's refresh_token). Benefits all OAuth MCAs.
    if (mcaOAuth && shouldRefreshOAuthToken(credentials)) {
      const resolvedMcaId = resolveMcaIdForCallback(ctx, containerManager);
      if (resolvedMcaId) {
        const result = await mcaOAuth.refreshToken(ctx.userId, ctx.appId, resolvedMcaId);
        if (result.success) {
          log.info({ appId: ctx.appId, mcaId: resolvedMcaId }, 'Refreshed OAuth token');
          credentials = (await authManager.get(ctx.userId, ctx.appId)) ?? credentials;
        } else {
          // We do not break the endpoint: we serve the old token. The MCA will see the 401
          // from the provider and the user will reconnect. Log loud for diagnosis.
          console.warn(
            `[MCA Callback] OAuth refresh failed for ${ctx.appId} (mcaId: ${resolvedMcaId}): ${result.error}`,
          );
        }
      }
    }

    // Filter by requested keys if specified
    let secrets: Record<string, string>;
    if (body.keys && body.keys.length > 0) {
      secrets = {};
      for (const key of body.keys) {
        if (key in credentials) {
          secrets[key] = String(credentials[key]);
        }
      }
    } else {
      // Return all credentials as strings
      secrets = {};
      for (const [key, value] of Object.entries(credentials)) {
        secrets[key] = String(value);
      }
    }

    const response: GetUserSecretsResponse = {
      secrets: Object.keys(secrets).length > 0 ? secrets : null,
      authenticated: Object.keys(secrets).length > 0,
    };

    sendJson(res, 200, response);
    return true;
  } catch (error) {
    console.error('[MCA Callback] Error getting user secrets:', error);
    const response: GetUserSecretsResponse = {
      secrets: null,
      authenticated: false,
      error: error instanceof Error ? error.message : 'Failed to get credentials',
    };
    sendJson(res, 200, response);
    return true;
  }
}

async function handleUpdateUserSecrets(
  req: IncomingMessage,
  res: ServerResponse,
  callbackCtx: McaCallbackContext,
  authManager: AuthManager,
  mcaService?: McaService,
): Promise<boolean> {
  const body = await parseBody<UpdateUserSecretsRequest>(req);
  const owner = secretsOwnerUserId(callbackCtx);
  const ctx: McaCallbackContext = { ...callbackCtx, userId: owner.userId };

  log.info({ appId: ctx.appId, keys: Object.keys(body.secrets), channelId: ctx.channelId, userId: ctx.userId }, 'User secrets update');

  // Need both appId and userId
  if (!ctx.appId || !ctx.userId || !ctx.mcaId) {
    const response: UpdateUserSecretsResponse = {
      success: false,
      error: 'Missing appId, userId, or mcaId',
    };
    sendJson(res, 200, response);
    return true;
  }

  try {
    // Get existing credentials and merge with new ones
    const existing = (await authManager.get(ctx.userId, ctx.appId)) || {};
    const merged = { ...existing, ...body.secrets };

    // Save updated credentials
    await authManager.set(ctx.userId, ctx.appId, ctx.mcaId, merged);

    const response: UpdateUserSecretsResponse = {
      success: true,
    };
    sendJson(res, 200, response);
    return true;
  } catch (error) {
    console.error('[MCA Callback] Error updating user secrets:', error);
    const response: UpdateUserSecretsResponse = {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update credentials',
    };
    sendJson(res, 200, response);
    return true;
  }
}

async function handleAuthError(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
): Promise<boolean> {
  const body = await parseBody<ReportAuthErrorRequest>(req);

  log.warn({ appId: ctx.appId, error: body.error, message: body.message, canRetry: body.canRetry, channelId: ctx.channelId }, 'Auth error reported');

  // TODO: Handle different error types

  const response: ReportAuthErrorResponse = {
    action: body.canRetry ? 'retry' : 'reauth',
  };

  sendJson(res, 200, response);
  return true;
}

// ============================================================================
// LIFECYCLE
// ============================================================================

async function handleHealthReport(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
): Promise<boolean> {
  const body = await parseBody<ReportHealthRequest>(req);

  log.info({ appId: ctx.appId, status: body.status, message: body.message, issueCount: body.issues?.length || 0 }, 'Health report');

  // TODO: Update MCA health status in registry

  const response: ReportHealthResponse = {
    acknowledged: true,
  };

  sendJson(res, 200, response);
  return true;
}

// ============================================================================
// EMAIL NOTIFICATION (via Resend)
// ============================================================================

/**
 * Handle email/send requests from the Messaging MCA.
 *
 * The MCA provides subject + content (email-safe HTML). The backend:
 *   1. Resolves the user's email from the channel context (userId → users collection)
 *   2. Takes the agent's HTML as-is — no wrapping template
 *   3. Appends a full-width Teros banner at the bottom (CTA → os.teros.ai)
 *   4. Sends via Resend from the configured from address
 *
 * The agent never sees the user's email or the Resend API key.
 */
async function handleEmailSend(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: McaCallbackContext,
  db: Db,
  secretsManager: SecretsManager,
): Promise<boolean> {
  // Parse request body
  const body = await parseBody<{ subject: string; content: string }>(req);

  if (!body.subject || !body.content) {
    sendJson(res, 400, { error: 'Missing required fields: subject, content' });
    return true;
  }

  // Resolve userId from context
  let userId = ctx.userId;

  // Fallback: resolve from channelId
  if (!userId && ctx.channelId) {
    const channel = await db.collection('channels').findOne({ channelId: ctx.channelId });
    if (channel?.userId) {
      userId = channel.userId;
    }
  }

  if (!userId) {
    sendJson(res, 401, { error: 'Cannot resolve user from channel context' });
    return true;
  }

  // Get user email from users collection
  const user = await db.collection<{ userId: string; profile?: { email?: string; displayName?: string } }>('users').findOne({ userId });
  if (!user?.profile?.email) {
    sendJson(res, 400, { error: 'User does not have an email address on file' });
    return true;
  }

  const userEmail = user.profile.email;

  const terosBanner = notificationBanner(configuredEmailOrigin());

  // If the content is already a full HTML document, insert the banner before </body>.
  // Otherwise, wrap the fragment in a minimal document with the banner appended.
  let html: string;
  if (/<\/body>/i.test(body.content)) {
    html = body.content.replace(/<\/body>/i, terosBanner + '\n</body>');
  } else {
    html = '<!DOCTYPE html>\n<html lang="es">\n<head>\n  <meta charset="UTF-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1.0">\n  <meta http-equiv="X-UA-Compatible" content="IE=edge">\n</head>\n<body style="margin: 0; padding: 0;">\n' + body.content + '\n' + terosBanner + '\n</body>\n</html>';
  }
  html = pointCloudLinksAtThisInstall(html);

  // Get Resend API key from system secrets
  const emailSecret = secretsManager.system('email');
  if (!emailSecret?.resendApiKey) {
    sendJson(res, 503, { error: 'Resend API key not configured' });
    return true;
  }

  // Send via Resend
  try {
    const { Resend } = await import('resend');
    const resend = new Resend(emailSecret.resendApiKey);

    const sender = isCloudEdition()
      ? { fromEmail: 'noreply@teros.ai', fromName: config.email?.fromName || 'Teros' }
      : emailSender(secretsManager);
    if (!sender) {
      sendJson(res, 503, { error: 'Email has no sender address. An admin sets one in Setup > Email.' });
      return true;
    }
    const { fromEmail, fromName } = sender;

    const resendResult = await resend.emails.send({
      from: `${fromName} <${fromEmail}>`,
      to: userEmail,
      subject: body.subject,
      html,
    });

    if (resendResult.error) {
      console.error('[MCA Callback] Resend error:', resendResult.error);
      sendJson(res, 500, { error: `Resend error: ${resendResult.error.message}` });
      return true;
    }

    log.info({ userEmail, subject: body.subject }, 'Notification email sent');

    sendJson(res, 200, {
      success: true,
      messageId: resendResult.data?.id,
      sentTo: userEmail,
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[MCA Callback] Error sending notification email:', message);
    sendJson(res, 500, { error: `Failed to send email: ${message}` });
    return true;
  }
}
