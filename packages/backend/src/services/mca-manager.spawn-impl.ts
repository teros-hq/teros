/**
 * MCA Manager — Spawn implementation sub-module
 *
 * spawnContainer(), spawnStdio(), buildExecutionConfig().
 * Depends on SpawnContext from mca-manager.spawn.ts.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MCA_AUTH_REVISION } from '@teros/shared';
import { randomBytes } from 'crypto';
import { existsSync, readFileSync, readdirSync, mkdirSync } from 'fs';
import { delimiter, dirname, join } from 'path';
import { createInterface } from 'readline';
import { fileURLToPath } from 'url';
import type { Readable } from 'stream';
import type { App, McpCatalogEntry } from '../types/database';
import { resolveMongoTarget } from '../db/mongo-target';
import { reportError } from '../lib/observability';
import { createLogger } from '../lib/logger';
import { McaHttpClient } from './mca-http-client';
import type { ManagedMca, ToolDefinition, ExecutionConfig } from './mca-manager.types';
import type { SpawnContext } from './mca-manager.spawn';
import { setupWatchdog } from './mca-manager.spawn';
import { resolveDockerNetworks } from './mca-network-policy';

// This package is ESM ("type": "module") — __dirname must be derived, same as config.ts
const __dirname = dirname(fileURLToPath(import.meta.url));

const log = createLogger('McaManager');

// Regex for environment variable interpolation: matches ${VAR} or $VAR
const ENV_VAR_PATTERN = /\$\{([^}]+)\}|\$([A-Z_][A-Z0-9_]*)/g;

/** Loopback hosts that resolve to the container itself and must be rewritten. */
const MONGO_LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Origin injected as `MCA_BACKEND_URL` for both process and container spawn.
 * A configured `STATIC_BASE_URL` is this backend's public origin (a trailing
 * `/static` suffix is stripped). Otherwise the process is reached on its own
 * port. This never substitutes a Teros production host.
 *
 * @spec BURL-REQ-2
 */
export function backendUrlForMca(serverPort: number): string {
  const configured = process.env.STATIC_BASE_URL?.trim();
  const staticBaseUrl = configured ? configured : `http://localhost:${serverPort}/static`;
  const backendUrl = staticBaseUrl.replace('/static', '').trim();
  if (!backendUrl) {
    throw new Error(
      'MCA_BACKEND_URL could not be derived. Set STATIC_BASE_URL to this backend origin. Spawn does not default to a Teros host.',
    );
  }
  return backendUrl;
}

/**
 * Rewrite loopback hosts in a Mongo URI to a container-reachable host, touching
 * ONLY the authority's host list. A global replace over the whole URI would also
 * mangle a `localhost` appearing in the credentials, the database-name path
 * segment, or a query param like `authSource` — corrupting auth or splitting the
 * MCA onto a different database. Handles multi-host (replica set) authorities;
 * anything that doesn't parse as `mongodb[+srv]://` is returned unchanged.
 *
 * Each comma-separated host entry is matched WHOLE (host + optional :port, IPv6
 * brackets kept intact) and rewritten only on an EXACT loopback match — so a
 * legit hostname that merely contains "localhost" (e.g. `localhost.corp.net`) is
 * left alone, and the IPv6 loopback `[::1]` — which the old substring replace
 * missed entirely, leaving containers pointed at their own loopback — is covered.
 */
function rewriteMongoUriHost(uri: string, host: string): string {
  return uri.replace(
    /^(mongodb(?:\+srv)?:\/\/)(?:([^@/]*)@)?([^/?]+)/,
    (_m, scheme: string, creds: string | undefined, hosts: string) => {
      const rewritten = hosts
        .split(',')
        .map((entry) => {
          // Split host from optional :port, keeping an IPv6 [..] literal intact.
          const parts = entry.match(/^(\[[^\]]+\]|[^:]+)(:\d+)?$/);
          if (!parts) return entry;
          const [, hostPart, port = ''] = parts;
          return MONGO_LOOPBACK_HOSTS.has(hostPart) ? `${host}${port}` : entry;
        })
        .join(',');
      return `${scheme}${creds !== undefined ? `${creds}@` : ''}${rewritten}`;
    },
  );
}

/**
 * Resolves the host-side path of the workspace volume for the app owner.
 * Used by MCAs that need to translate /workspace paths for Docker bind mounts
 * (e.g. mca.teros.bash) or to provision persistent app-data directories.
 *
 * Returns undefined if the volume cannot be resolved (logs a warning).
 */
/**
 * Host path of the workspace volume for this app. The workspace is the same
 * one `MCA_WORKSPACE_ID` names, including a user-owned app's private workspace.
 * A failed lookup refuses the spawn.
 *
 * @spec WPATH-REQ-2
 */
async function requireWorkspaceHostPath(ctx: SpawnContext, app: App): Promise<string> {
  const label = `${app.mcaId} (${app.appId})`;
  const workspaceId = await resolveSpawnWorkspaceId(ctx, app);
  if (!ctx.config.volumeService) {
    throw new Error(
      `Cannot spawn ${label}: VolumeService is not available. MCA_WORKSPACE_PATH is required.`,
    );
  }
  const db = (ctx.config.volumeService as unknown as { db?: import('mongodb').Db }).db;
  const workspace = await db?.collection('workspaces').findOne({ workspaceId });
  const volumeId = typeof workspace?.volumeId === 'string' ? workspace.volumeId : '';
  if (!volumeId) {
    throw new Error(
      `Cannot spawn ${label}: workspace ${workspaceId} has no volume. MCA_WORKSPACE_PATH is required.`,
    );
  }
  const volume = await ctx.config.volumeService.getVolume(volumeId);
  const hostPath = volume?.hostPath?.trim() ?? '';
  if (!hostPath) {
    throw new Error(
      `Cannot spawn ${label}: volume ${volumeId} has no host path. MCA_WORKSPACE_PATH is required.`,
    );
  }
  return hostPath;
}

export function maskedAppDataMount(workspaceHostPath: string): { hostPath: string; containerPath: string; readOnly: boolean } {
  mkdirSync(join(workspaceHostPath, '.apps'), { recursive: true });
  const emptyDir = join(dirname(workspaceHostPath), '.teros-empty');
  mkdirSync(emptyDir, { recursive: true });
  if (readdirSync(emptyDir).length > 0) {
    throw new Error(`Cannot hide /workspace/.apps: ${emptyDir} is not empty.`);
  }
  return { hostPath: emptyDir, containerPath: '/workspace/.apps', readOnly: true };
}

/**
 * Workspace id written to `MCA_WORKSPACE_ID`.
 * A workspace owner id is used as-is. A user owner resolves that user's
 * existing private workspace. Anything else fails the spawn.
 *
 * @spec MCAWS-REQ-3
 */
export async function resolveSpawnWorkspaceId(ctx: SpawnContext, app: App): Promise<string> {
  const ownerId = typeof app.ownerId === 'string' ? app.ownerId.trim() : '';
  const label = `${app.mcaId} (${app.appId})`;
  if (!ownerId) {
    throw new Error(
      `Cannot spawn ${label}: no workspace can be determined because ownerId is empty. MCA_WORKSPACE_ID is required.`,
    );
  }

  const ownerType = app.ownerType as string | undefined;
  const idIsWorkspace = ownerId.startsWith('work_') || ownerId.startsWith('ws_');
  if (!ownerType || ownerType === 'workspace' || idIsWorkspace) {
    return ownerId;
  }

  const workspaceService = (
    ctx.mcaService as unknown as {
      workspaceService?: {
        findPrivateWorkspace(ownerId: string): Promise<{ workspaceId: string } | null>;
      };
    }
  ).workspaceService;
  if (!workspaceService?.findPrivateWorkspace) {
    throw new Error(
      `Cannot spawn ${label}: owner ${ownerId} is not a workspace and the private workspace cannot be looked up. MCA_WORKSPACE_ID is required.`,
    );
  }
  const found = await workspaceService.findPrivateWorkspace(ownerId);
  const workspaceId = found?.workspaceId?.trim() ?? '';
  if (!workspaceId) {
    throw new Error(
      `Cannot spawn ${label}: owner ${ownerId} has no private workspace. MCA_WORKSPACE_ID is required and is not the user id.`,
    );
  }
  return workspaceId;
}

export async function spawnContainer(
  ctx: SpawnContext,
  appId: string,
  app: App,
  mca: McpCatalogEntry,
  restartCount: number,
): Promise<ManagedMca> {
  const containerMode = mca.runtime?.containerMode || 'shared';
  log.info({ appId, containerMode }, 'Spawning container for MCA');

  // Create placeholder entry
  const managed: ManagedMca = {
    appId,
    mcaId: app.mcaId,
    appName: app.name,
    client: null,
    transport: null,
    tools: [],
    toolNameMapping: new Map(),
    status: 'starting',
    lastUsed: new Date(),
    restartCount,
  };
  ctx.mcas.set(appId, managed);

  try {
    // Resolve volume mounts from app configuration
    const volumes: Array<{ hostPath: string; containerPath: string; readOnly: boolean }> = [];

    if (app.volumes?.length && ctx.config.volumeService) {
      const resolvedMounts = await ctx.config.volumeService.resolveVolumeMounts(
        app.volumes,
        app.ownerId,
      );
      volumes.push(...resolvedMounts.filter(
        (mount) => mount.containerPath !== '/workspace' && mount.containerPath !== '/app-data',
      ));
      log.debug({ appId, volumeCount: volumes.length }, 'Resolved volume mounts');
    }

    // Build environment variables for the container
    const workspaceId = await resolveSpawnWorkspaceId(ctx, app);

    const environment: Record<string, string> = {
      MCA_APP_ID: appId,
      MCA_APP_NAME: app.name,
      MCA_MCP_ID: app.mcaId,
      MCA_OWNER_ID: app.ownerId,
      MCA_OWNER_TYPE: app.ownerType || 'workspace',
      MCA_WORKSPACE_ID: workspaceId,
    };

    // Add MongoDB connection info (for MCAs that need direct DB access).
    // The URI must be reachable from INSIDE the spawned container. A `localhost`
    // in the backend's URI is the backend host's loopback — inside the container it
    // resolves to the container itself (→ ECONNREFUSED ::1/127.0.0.1:27017). Rewrite
    // localhost/127.0.0.1 to the container-reachable MONGO host.
    //
    // This host is NOT the backend host. Mongo is published on the host loopback
    // (docker-compose.yml: 127.0.0.1:27017), so `host.docker.internal` (the bridge
    // gateway used for the WS callback) is refused by that loopback-only socket.
    // Internal MCAs (scheduler, memory, …) that hold direct Mongo access join
    // `teros_teros-network`, where Mongo resolves as the compose service DNS
    // `mongodb` — the correct default (ctx.containerMongoHost). In a real compose/k8s
    // deploy the backend URI already targets a service name (no localhost) so the
    // rewrite is a no-op. The URI and database name come from the same place as
    // the backend (MONGO-REQ-1): the environment, then the database secret.
    // Spawn does not invent mongodb://localhost:27017 or the database name teros.
    //
    // MCA_MONGODB_URI is an explicit override for remote-execution machines whose
    // containers reach Mongo over a private network the backend's own URI can't
    // describe (documented in .env.example / TWO-HOST-SEPARATION-PLAN). It is used
    // VERBATIM — no loopback rewrite — since it already targets the reachable host.
    let databaseSecret: { uri?: string; database?: string } | undefined
    let secretError: string | undefined
    try {
      databaseSecret = ctx.config.secretsManager?.system?.('database')
    } catch (error) {
      secretError = error instanceof Error ? error.message : String(error)
    }
    const mongoTarget = resolveMongoTarget({
      envUri: process.env.MCA_MONGODB_URI || process.env.MONGODB_URI,
      envDatabase: process.env.MONGODB_DATABASE || process.env.MONGODB_DB_NAME,
      secretUri: databaseSecret?.uri,
      secretDatabase: databaseSecret?.database,
      secretError,
    })
    const mongoOverride = process.env.MCA_MONGODB_URI?.trim()
    environment.MONGODB_URI = mongoOverride
      ? mongoOverride
      : rewriteMongoUriHost(mongoTarget.uri, ctx.containerMongoHost)
    // Both names MCAs read. Same database the backend resolved.
    environment.MONGODB_DATABASE = mongoTarget.database
    environment.MONGODB_DB_NAME = mongoTarget.database

    // Add WebSocket connection info if connection manager is available
    if (ctx.connectionManager) {
      // MCACONN-REQ-5: the URL carries only the appId. The secret goes in its
      // own variable and never leaves the container: the MCA answers an HMAC
      // challenge with it.
      const wsSecret = ctx.connectionManager.registerPendingConnection(
        app.appId,
        app.mcaId,
        app.ownerId,
      );
      environment.MCA_WS_URL = `ws://${ctx.containerBackendHost}:${ctx.config.serverPort}/mca?appId=${app.appId}`;
      environment.MCA_WS_SECRET = wsSecret;
      log.debug({ appId }, 'McaManager operation');
    }

    // Add backend URL for OAuth redirects
    environment.MCA_BACKEND_URL = backendUrlForMca(ctx.config.serverPort);

    // Callback URL for containerized (HTTP) MCAs so they can reach the backend
    // at boot, not just during tool calls (per-call callbackUrl still arrives in
    // the execution context). Needed by MCAs with native events — e.g. Telegram
    // auto-starts its event watcher on startup and emits telegram.message.*
    // without any tool call. Same container-reachable host used for the per-call
    // callbackUrl (mca-manager.tools.ts) and the WS URL above. Auth is the
    // per-container MCA_CALLBACK_TOKEN, injected by the container backend; the
    // separate MCA_REQUEST_SIGNING_SECRET is injected by the container manager
    // (MCAKEY-REQ-1).
    environment.MCA_CALLBACK_URL = `http://${ctx.containerBackendHost}:${ctx.config.serverPort}/mca/callback/${appId}`;

    // Inject MCA secrets as SECRET_MCA_* env vars so HTTP containerized MCAs can read them.
    // This mirrors what buildExecutionConfig() does for stdio MCAs.
    // @fixme nira - 2026.10.18 : use getMcaFresh so credentials created/edited after
    // backend boot are visible without restart (was secretsManager.mca which reads cache)
    const mcaSecrets = ctx.config.secretsManager?.getMcaFresh(app.mcaId);
    const mcaSecretEnv: Record<string, string> = {};
    if (mcaSecrets) {
      for (const [k, v] of Object.entries(mcaSecrets)) {
        if (v !== undefined && v !== null) {
          const envKey = ctx.toEnvKey('SECRET_MCA', k);
          mcaSecretEnv[envKey] = String(v);
          environment[envKey] = String(v);
        }
      }
    }

    // Inject system-level environment variables from manifest (e.g. DOCKER_HOST, DOCKER_ENV_DOMAIN)
    // These are merged before per-MCA overrides so the latter can take precedence.
    // Values support $VAR or ${VAR} interpolation against the backend process environment
    // and the container environment built so far (e.g. ${MCA_APP_ID} for per-container proxy routing).
    if (mca.runtime?.systemEnvironment) {
      for (const [key, value] of Object.entries(mca.runtime.systemEnvironment)) {
        const resolved = value.replace(new RegExp(ENV_VAR_PATTERN.source, 'g'), (_, braced, bare) => {
          const envKey = braced ?? bare;
          return environment[envKey] ?? mcaSecretEnv[envKey] ?? process.env[envKey] ?? '';
        });
        environment[key] = resolved;
      }
      log.debug({ appId }, 'McaManager operation');
    }

    // Mount a persistent app-data directory into /app-data if the MCA requests it.
    // The directory lives at {workspaceHostPath}/.apps/{app.name}/ on the host.
    // This allows MCAs like WhatsApp (WAHA) to persist session state across container restarts.
    if (mca.runtime?.appDataMount === true) {
      const workspaceHostPath = await requireWorkspaceHostPath(ctx, app);
      const appDataHostPath = `${workspaceHostPath}/.apps/${app.name}`;
      mkdirSync(appDataHostPath, { recursive: true });
      volumes.push({
        hostPath: appDataHostPath,
        containerPath: '/app-data',
        readOnly: false,
      });
      log.info({ appId, appDataHostPath }, 'Mounted persistent app-data directory');
    }

    // Mount the owner's workspace volume at /workspace when the MCA requests it
    // (e.g. mca.teros.bash). Gives the container direct read-write access to the
    // user's workspace files — which, unlike the container FS, persist. Paired
    // with appDataMount, whose .apps/{name} dir also lives under this volume.
    if (mca.runtime?.workspaceMount === true) {
      const workspaceHostPath = await requireWorkspaceHostPath(ctx, app);
      volumes.push({
        hostPath: workspaceHostPath,
        containerPath: '/workspace',
        readOnly: false,
      });
      environment.MCA_WORKSPACE_PATH = '/workspace';
      log.info({ appId, workspaceHostPath }, 'Mounted workspace at /workspace');
      if (mca.runtime?.workspaceHideAppData === true) {
        volumes.push(maskedAppDataMount(workspaceHostPath));
        log.info({ appId }, 'Masked /workspace/.apps with an empty read-only directory');
      }
    }

    // @todo alice - 2026.04.25 : remove this comment once .sessions/ dir is cleaned up from host
    // WAHA sessions are now persisted via appDataMount (workspaceHostPath/.apps/{app.name})
    // mounted at /app-data, with WAHA_SESSIONS_FOLDER=/app-data set in the manifest.

    // Add system-level volume mounts from manifest (e.g. a Docker socket)
    if (mca.runtime?.systemVolumes?.length) {
      for (const sv of mca.runtime.systemVolumes) {
        volumes.push({
          hostPath: sv.hostPath,
          containerPath: sv.containerPath,
          readOnly: sv.readOnly ?? false,
        });
      }
      log.debug({ appId }, 'McaManager operation');
    }

    // Pick the container's Docker network(s). Every MCA joins its workspace
    // network (workspace isolation — incident-2026-08-14, Capa A). Internal-access
    // MCAs also join the platform network (Mongo/Qdrant); egress MCAs also join
    // the dedicated, internal-service-free `teros_egress` network (so a compromised
    // egress MCA can't reach Mongo/Qdrant at the network layer — defence beyond the
    // app SSRF guard). Everything else gets only the workspace network. In prod,
    // host iptables on the egress subnet also drop metadata + RFC1918. See
    // mca-network-policy.ts + scripts/setup-egress-firewall.sh.
    const dockerNetworks = resolveDockerNetworks(mca.network, app.ownerId);

    // Start container with resolved volumes, container mode, custom image, and environment
    let containerInfo = await ctx.containerManager.getOrStart(app.mcaId, {
      volumes: volumes.map((v) => ({
        hostPath: v.hostPath,
        containerPath: v.containerPath,
        readOnly: v.readOnly,
      })),
      appId,
      containerMode,
      image: mca.runtime?.dockerImage,
      environment,
      dockerNetworks,
      // Per-MCA runtime resource caps from the manifest. Without these, the
      // container backend falls back to fleet-wide defaults (or unlimited), so a
      // memory-hungry/runaway MCA can exhaust host resources. Honored by the
      // docker backend via `options.cpus ?? defaultCpus` / `memoryMb ?? default`.
      cpus: mca.runtime?.resources?.cpus,
      memoryMb: mca.runtime?.resources?.memoryMb,
    });
    log.debug({ appId }, 'McaManager operation');

    // Store container key for later use (touch, etc.)
    // For shared mode: mcpId, for per-app mode: appId
    managed.containerKey = containerMode === 'per-app' ? appId : app.mcaId;

    // Create HTTP client with the per-container request signing secret
    // (incident-2026-08-14 Layer B). The container manager generated it with
    // the container and injected it as MCA_REQUEST_SIGNING_SECRET. It is NOT
    // the callback token: MCA_CALLBACK_TOKEN only authorizes MCA→backend
    // callbacks (MCAKEY-REQ-1, MCAKEY-REQ-2).
    // @spec MCAKEY-REQ-2
    const signingSecret = ctx.containerManager.getRequestSigningSecret(managed.containerKey);
    // Defensive: if signingSecret is undefined (e.g. a container entry somehow
    // survived without its secret registration), the HTTP client cannot sign
    // requests and the container would reject them with "missing signature or
    // toolCallId". Restart the container to obtain a fresh secret.
    if (!signingSecret) {
      log.warn({ appId, containerKey: managed.containerKey }, 'No request signing secret for container — forcing restart to get a fresh one');
      await ctx.containerManager.stop(managed.containerKey);
      containerInfo = await ctx.containerManager.getOrStart(app.mcaId, {
        volumes: volumes.map((v) => ({
          hostPath: v.hostPath,
          containerPath: v.containerPath,
          readOnly: v.readOnly,
        })),
        appId,
        containerMode,
        image: mca.runtime?.dockerImage,
        environment,
        dockerNetworks,
        cpus: mca.runtime?.resources?.cpus,
        memoryMb: mca.runtime?.resources?.memoryMb,
      });
      const freshSecret = ctx.containerManager.getRequestSigningSecret(managed.containerKey);
      if (!freshSecret) {
        throw new Error(`Failed to obtain request signing secret for container ${managed.containerKey} even after restart`);
      }
      const freshHttpClient = new McaHttpClient({ baseUrl: containerInfo.baseUrl, signingSecret: freshSecret });
      ctx.httpClients.set(appId, freshHttpClient);
    } else {
      const existingHttpClient = new McaHttpClient({ baseUrl: containerInfo.baseUrl, signingSecret });
      ctx.httpClients.set(appId, existingHttpClient);
    }

    const health = await ctx.httpClients.get(appId)!.healthCheck();
    if (health.authRevision !== MCA_AUTH_REVISION) {
      await ctx.containerManager.stop(managed.containerKey);
      throw new Error(
        `MCA runtime for ${app.mcaId} is older than this backend (auth revision ${health.authRevision ?? 1}, needs ${MCA_AUTH_REVISION}): pull the MCA runtime images of this release and try again`,
      );
    }

    // Discover tools via HTTP
    const toolsResponse = await ctx.httpClients.get(appId)!.listTools();
    const toolNameMapping = new Map<string, string>();
    const tools: ToolDefinition[] = [];

    for (const tool of toolsResponse.tools) {
      const originalName = tool.name;
      const kebabToolName = originalName.replace(/_/g, '-');
      const sanitizedName = `${managed.appName}_${kebabToolName}`;

      toolNameMapping.set(sanitizedName, originalName);

      if (originalName.startsWith('_')) {
        log.trace({ originalName }, 'Skipping internal tool');
        continue;
      }

      tools.push({
        name: sanitizedName,
        description: tool.description || '',
        input_schema: {
          type: 'object' as const,
          properties: tool.parameters?.properties || {},
          required: tool.parameters?.required,
        },
      });
    }

    log.info({ appId, toolCount: tools.length }, 'Discovered tools from container');
    tools.forEach((tool) => log.debug({ toolName: tool.name }, 'Discovered tool'));

    // Update managed entry
    managed.tools = tools;
    managed.toolNameMapping = toolNameMapping;
    managed.status = 'ready';
    managed.restartCount = 0; // started OK — clear the retry counter (TER-559)
    managed.errorAt = undefined; // clear error timestamp on successful start

    return managed;
  } catch (error: any) {
    log.error({ err: error, appId }, 'Failed to spawn container');
    reportError(error, { area: 'spawnContainer', extra: { appId, mcaId: app.mcaId } });
    managed.status = 'error';
    managed.lastError = error.message;
    managed.errorAt = new Date();
    throw error;
  }
}

export async function spawnStdio(
  ctx: SpawnContext,
  appId: string,
  app: App,
  mca: McpCatalogEntry,
  restartCount: number,
): Promise<ManagedMca> {
  log.info({ appId }, 'Spawning stdio process for MCA');

  // Create placeholder entry
  const managed: ManagedMca = {
    appId,
    mcaId: app.mcaId,
    appName: app.name,
    client: null as any, // Will be set below
    transport: null as any, // Will be set below
    tools: [],
    toolNameMapping: new Map(),
    status: 'starting',
    lastUsed: new Date(),
    restartCount,
  };
  ctx.mcas.set(appId, managed);

  try {
    // Build execution config
    const { command, args, cwd, environment } = await buildExecutionConfig(ctx, app, mca);

    log.debug({ command, args }, 'Spawn command');
    log.debug({ cwd }, 'Spawn CWD');

    // Log which secret env vars are set for debugging — never their values.
    // Everything under the SECRET_MCA_*/SECRET_USER_* prefixes is a secret by
    // construction, so mask all values (a keyword allowlist like KEY/TOKEN/
    // PASSWORD leaks *_SECRET, *_CREDENTIAL, *_AUTH, webhook URLs, etc.).
    const secretEnvVars = Object.entries(environment)
      .filter(([k]) => k.startsWith('SECRET_MCA_') || k.startsWith('SECRET_USER_'))
      .map(([k]) => `${k}=***`);
    log.debug({ secretEnvVars }, 'Secret env vars');

    // Verify CWD exists
    const { existsSync } = await import('fs');
    if (!existsSync(cwd)) {
      throw new Error(`CWD does not exist: ${cwd}`);
    }
    log.debug({ cwd }, 'CWD exists');

    // Create stdio transport with stderr piped for logging
    const transport = new StdioClientTransport({
      command,
      args,
      env: environment,
      cwd,
      stderr: 'pipe', // Capture stderr for per-MCA logging
    });

    // Create MCP client
    const client = new Client(
      {
        name: `teros-mca-${appId}`,
        version: '1.0.0',
      },
      {
        capabilities: {},
      },
    );

    // Connect
    log.debug({ appId }, 'Connecting to MCA process');
    await client.connect(transport);
    log.info({ appId }, 'Connected to MCA');

    // Setup stderr logging after connection
    ctx.setupStderrLogging(appId, managed.appName, managed.mcaId, transport);

    // Discover tools
    const toolsResponse = await client.listTools();
    const toolNameMapping = new Map<string, string>();

    // Prefix tool names with app name (user-defined, unique per user)
    // Format: <app-name>_<tool-kebab> e.g., bash_bash, gmail-work_read-email
    // Tool names use kebab-case (underscores converted to hyphens)
    // Internal tools (starting with _) are kept in mapping but not exposed to LLM
    const tools: ToolDefinition[] = [];

    for (const tool of toolsResponse.tools) {
      const originalName = tool.name;
      // Convert tool name to kebab-case: read_email -> read-email
      const kebabToolName = originalName.replace(/_/g, '-');
      const sanitizedName = `${managed.appName}_${kebabToolName}`;

      // Always add to mapping (needed for health check and internal tools)
      toolNameMapping.set(sanitizedName, originalName);

      // Skip internal tools (starting with _) from public tool list
      if (originalName.startsWith('_')) {
        log.trace({ originalName }, 'Skipping internal tool');
        continue;
      }

      // MCP tools return JSON Schema which should have type: 'object'
      const inputSchema = tool.inputSchema as {
        type: 'object';
        properties: Record<string, any>;
        required?: string[];
      };

      tools.push({
        name: sanitizedName,
        description: tool.description || '',
        input_schema: {
          type: 'object' as const,
          properties: inputSchema.properties || {},
          required: inputSchema.required,
        },
      });
    }

    log.info({ appId, toolCount: tools.length }, 'Discovered public tools from MCA');
    tools.forEach((tool) => log.debug({ toolName: tool.name }, 'Discovered tool'));

    // Update managed entry
    managed.client = client;
    managed.transport = transport;
    managed.tools = tools;
    managed.toolNameMapping = toolNameMapping;
    managed.status = 'ready';
    managed.restartCount = 0; // started OK — clear the retry counter
    managed.errorAt = undefined; // clear error timestamp on successful start

    // Setup watchdog for this process
    setupWatchdog(ctx, appId, transport);

    // Perform initial health check (async, don't block spawn)
    ctx.performInitialHealthCheck(appId).catch((err) => {
      log.warn({ err, appId }, 'Initial health check failed');
    });

    return managed;
  } catch (error: any) {
    log.error({ err: error, appId }, 'Failed to spawn MCA');
    log.error({ err: error }, 'Full spawn error');
    reportError(error, { area: 'spawnStdio', extra: { appId, mcaId: app.mcaId } });
    managed.status = 'error';
    managed.lastError = error.message;
    managed.errorAt = new Date();
    throw error;
  }
}

/**
 * Stdio spawn environment. Shared-app user credentials come from the secure
 * store. `app.auth` is not read (MCAWS-REQ-4).
 *
 * @spec MCAWS-REQ-4
 */
export async function buildExecutionConfig(
  ctx: SpawnContext,
  app: App,
  mca: McpCatalogEntry,
): Promise<ExecutionConfig> {
  const execution = mca.execution;

  // Build CWD (MCA's configured working directory)
  const cwd = execution.cwd
    ? `${ctx.config.mcaBasePath}/${execution.cwd}`
    : ctx.config.mcaBasePath;

  // Build environment variables
  const environment: Record<string, string> = {
    ...(process.env as Record<string, string>),
    MCA_APP_ID: app.appId,
    MCA_APP_NAME: app.name,
    MCA_MCP_ID: app.mcaId,
    MCA_CWD: cwd,
    MCA_OWNER_ID: app.ownerId,
    MCA_OWNER_TYPE: app.ownerType || 'workspace',
  };
  // A parent process may have leaked the retired mount variable. The child
  // must not see it: readers use MCA_WORKSPACE_PATH only.
  delete environment.MCA_VOLUME_MOUNT_PATH;

  // ── Callback token for stdio MCAs (401 storm fix, 2026-09-20..24) ────────
  //
  // The SDK signs every MCA→backend callback with MCA_CALLBACK_TOKEN
  // (Bearer) and authenticateCallback rejects any request without a valid
  // registered token (SEC-5). Container MCAs get theirs injected by the
  // Docker backend; stdio MCAs had NONE — so every ctx.volume call from a
  // stdio MCA 401'd for 4 days (the canonical case was the now-retired
  // mca.teros.admin.filesystem).
  //
  // Register a fresh token under the appId (the key authenticateCallback
  // tries first, mirroring per-app container mode). The registration and the
  // child process are born and die together: a backend restart kills the
  // children (PM2 fork) and the next spawn re-registers, so the in-memory
  // map can never hold a token for a process that isn't ours.
  const callbackToken = randomBytes(32).toString('hex');
  try {
    ctx.containerManager.registerCallbackToken(app.appId, callbackToken, app.mcaId);
  } catch (error: any) {
    // Never break spawn over registration: log and still inject the token —
    // if the manager truly lacks the method, callbacks will 401 visibly
    // (same failure mode as before, no worse), and the manager is always
    // constructed with the real class in production.
    log.warn(
      { appId: app.appId, err: error?.message },
      'Failed to register stdio callback token — MCA→backend callbacks may 401',
    );
  }
  environment.MCA_CALLBACK_TOKEN = callbackToken;

  // The SDK reads MCA_WORKSPACE_ID and throws if it is missing. It does not
  // fall back to a user id. HTTP containers set the same variable in spawnContainer.
  environment.MCA_WORKSPACE_ID = await resolveSpawnWorkspaceId(ctx, app);

  // Catalog commands are bare names (`tsx`) resolved via PATH. Runners like
  // `bun run`/`pnpm` prepend node_modules/.bin automatically, but a directly
  // launched backend (pm2 → tsx) does not — prepend the backend and repo-root
  // .bin dirs so stdio MCAs spawn regardless of how the backend was started.
  const binDirs = [
    join(__dirname, '..', '..', 'node_modules', '.bin'),
    join(__dirname, '..', '..', '..', '..', 'node_modules', '.bin'),
  ];
  environment.PATH = [...binDirs, environment.PATH].filter(Boolean).join(delimiter);

  // Every stdio process gets the host path of its workspace volume, including
  // a user-owned app. A failed lookup refuses the spawn (WPATH-REQ-2).
  environment.MCA_WORKSPACE_PATH = await requireWorkspaceHostPath(ctx, app);

  // Add WebSocket connection info if connection manager is available
  if (ctx.connectionManager) {
    // MCACONN-REQ-5: appId only in the URL; the secret answers the challenge.
    const wsSecret = ctx.connectionManager.registerPendingConnection(
      app.appId,
      app.mcaId,
      app.ownerId,
    );
    environment.MCA_WS_URL = `ws://localhost:${ctx.config.serverPort}/mca?appId=${app.appId}`;
    environment.MCA_WS_SECRET = wsSecret;
  }

  // Add backend URL for OAuth redirects (MCAs use this to build auth URLs)
  environment.MCA_BACKEND_URL = backendUrlForMca(ctx.config.serverPort);

  // Add callback URL for stdio MCAs to access secrets via HTTP
  environment.MCA_CALLBACK_URL = `http://localhost:${ctx.config.serverPort}/mca/callback/${app.appId}`;

  // Add secrets as SECRET_MCA_* (loaded fresh from filesystem via SecretsManager)
  // @fixme nira - 2026.10.18 : use getMcaFresh so credentials created/edited after
  // backend boot are visible without restart (was secretsManager.mca which reads cache)
  const secrets = ctx.config.secretsManager?.getMcaFresh(app.mcaId);
  if (secrets) {
    for (const [key, value] of Object.entries(secrets)) {
      if (value !== undefined && value !== null) {
        environment[ctx.toEnvKey('SECRET_MCA', key)] = String(value);
      }
    }
  }

  // User credentials for a shared app come only from the secure store
  // (MCAWS-REQ-4). app.auth is not read, including when the store returns
  // empty. A store error aborts spawn. Personal apps skip this load: their
  // credentials are resolved per user at tool execution time (MUW-REQ-11).
  const authManager = ctx.mcaService['authManager'];
  log.debug({ appId: app.appId }, 'Loading credentials');

  const isPersonalApp = app.scope === 'personal';
  let userAuth: Record<string, unknown> | null = null;

  if (!isPersonalApp && app.ownerId) {
    if (!authManager) {
      throw new Error(
        `[McaManager.buildExecutionConfig] Cannot load credentials for app ${app.appId}: the secure store is not available. Spawn is aborted. app.auth is not used.`,
      );
    }
    try {
      const credentials = await authManager.get(app.ownerId, app.appId);
      log.debug({ appId: app.appId, ownerId: app.ownerId, keys: credentials ? Object.keys(credentials) : null }, 'Loaded credentials');
      userAuth = credentials && typeof credentials === 'object' ? credentials : null;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `[McaManager.buildExecutionConfig] Failed to load credentials for app ${app.appId} from the secure store: ${detail}. Spawn is aborted. app.auth is not used.`,
      );
    }
  }

  if (userAuth) {
    for (const [key, value] of Object.entries(userAuth)) {
      if (value !== undefined && value !== null) {
        environment[ctx.toEnvKey('SECRET_USER', key)] = String(value);
      }
    }
  }

  return {
    command: execution.command,
    args: execution.args,
    cwd,
    environment,
  };
}
