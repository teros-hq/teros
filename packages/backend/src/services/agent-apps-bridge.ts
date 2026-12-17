/**
 * Agent Apps Bridge
 *
 * THIN adapter between the self-contained Agent Apps module and the
 * Teros backend. This is the ONLY file that imports both worlds.
 *
 * It implements the McaManager public surface by delegating to
 * AgentAppsManager, so McaToolExecutor works without changes.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HealthIssue, HealthStatus as SharedHealthStatus } from '@teros/shared';
import type { Db } from 'mongodb';
import { reportError } from '../lib/observability';
import { createLogger as createTerosLogger } from '../lib/logger';
import { McaService } from './mca-service';
import { readerMayRun, readOnlyMemberMessage } from '../auth/workspace-access';
import { type AppRequirement, requirementsOf } from './agent-apps-bindings';
import { agentAppSeedPermission, isPrivateTool, normalizeToolName } from '../types/permissions';
import { truncateToolOutput, type HealthCheckResult, type ManagedMca, type StaticToolDefinition, type ToolDefinition, type ToolsForAppOptions } from './mca-manager.types';
import type { McaConnectionManager } from './mca-connection-manager';
import type { McaManager } from './mca-manager';
import type { RemoteDeviceGateway } from './remote-device-gateway';
import type { RemoteOfflineNotifier } from './remote-offline-notifier';
import type { RemoteTransferService } from './remote-transfer-service';
import type { FeatureFlagService } from './feature-flag-service';
import type { StationAccess, StationAppRef } from './station-access';
import type { ToolPermission } from '../types/database';
import type { StationRule } from './agent-apps/protocol-client';
import {
  AgentAppsManager,
  type AgentAppsConfig,
  type StationEndpoint,
  type RawToolDefinition,
  isForAgents,
  isForAppUi,
  type AnnouncePayload,
  type AnnounceResult,
  type DiscoveredApp,
  type Logger as AdapterLogger,
  type CallbackRequest,
  type CallbackResponse,
  type LifecycleInstallRequest,
  type LifecycleUninstallRequest,
  type LifecycleInstallResponse,
  type LifecycleUninstallResponse,
  type CallOrigin,
  type AppUiBundle,
} from './agent-apps';
import { CallbackHandlers, type CallbackHandlersConfig } from './agent-apps';
import { isBundledStationUrl, mcaMoveByAppId, reportedMcaId } from '@teros/shared';
import STATION_TOOLS from './agent-apps/station-tools.json';

type CuratedStationTools = Record<string, { tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }> }>;
import { isParkedName } from './moved-mcas';
import {
  issueMcaRelayTicket,
  relayedOutcome,
  releaseMcaRelayTicket,
  takeMcaRelayTicket,
  type McaRelayOutcome,
  type McaRelayTicket,
} from './mca-relay-tickets';

const log = createTerosLogger('AgentAppsBridge');

/** The backend package version, sent as the Host version at `initialize`. */
const BACKEND_VERSION: string = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'),
).version;

/**
 * Teros's Host identity and Host Capabilities at handshake: one connection
 * serves many users; nothing else is declared in this version.
 *
 * @spec AAHOST-REQ-4
 */
export const TEROS_HOST = { name: 'teros', version: BACKEND_VERSION } as const;
export const TEROS_HOST_CAPABILITIES = {
  directConnection: false,
  multiUser: true,
  /** Windows and inline renderers on the web (AAUI-REQ-5, AAUI-REQ-7). */
  ui: { bridge: [1], kit: [1], windows: true, renderers: true },
} as const;

// ---------------------------------------------------------------------------
// Config helper
// ---------------------------------------------------------------------------

export interface AgentAppsBridgeConfig {
  /** Station endpoints */
  stations: StationEndpoint[];
  /** Global bearer token */
  globalToken?: string;
  /** Tool call timeout (ms, default: 60_000) */
  toolCallTimeoutMs?: number;
  /** Server port (for compatibility) */
  serverPort?: number;
  /**
   * Local McaManager for Teros-native apps that run as local processes.
   * When set, apps unknown to the bridge are routed here instead of
   * returning "not found".
   */
  localManager?: McaManager;
  featureFlags: Pick<FeatureFlagService, 'resolve'>;
}

/** What the bridge needs to route an app: its catalog id, name and owning workspace. */
interface AppRouting {
  appId: string;
  mcaId: string;
  name: string;
  ownerId: string;
  /** The MCA a move made this installation for (an app with tools of its own). @spec AASTN-REQ-18 */
  movedFrom?: string;
}

/**
 * The tool result of a call whose Approval expired before the person
 * answered: the call is not run (AASTN-REQ-7).
 */
export function stationApprovalExpiredOutput(toolName: string): string {
  return `Approval expired: the permission to run '${toolName}' was answered after it expired, so the call was not run.`;
}

/** A Teros permission as the effect of a Station Rule. @spec AASTN-REQ-6 */
function effectOf(permission: ToolPermission): StationRule['effect'] {
  return permission === 'forbid' ? 'deny' : permission;
}

/** The id of the Rule Teros writes for a tool of an installation (one per tool). */
const ruleId = (installationId: string, tool: string) => `teros:${installationId}:${tool}`;

/** An Approval the Station raised for a call the person has not answered yet. */
interface PendingStationApproval {
  approvalId: string;
  expiresAt: string;
  appId: string;
  workspaceId: string;
}

/**
 * The Stations configured for this backend (`AGENT_APPS_STATIONS`, or a
 * wildcard `default` Station from `AGENT_APPS_DEFAULT_STATION_URL` when no
 * explicit Station is listed). The bridge and the Station routes exist iff
 * this is non-empty.
 *
 * @spec AAHOST-REQ-2
 */
export function configuredStations(cfg: {
  stations: Record<string, any>;
  defaultStationUrl?: string;
  stationToken?: string;
  localStationToken?: string;
}): StationEndpoint[] {
  const stations: StationEndpoint[] = Object.entries(cfg.stations).map(
    ([id, s]: [string, any]) => {
      const token = typeof s === 'object' && s !== null ? s.token : undefined;
      if (token !== undefined && (token === cfg.localStationToken || token === cfg.stationToken)) {
        throw new Error(`AGENT_APPS_STATIONS: the station of ${JSON.stringify(id)} needs a token of its own`);
      }
      return {
        id,
        url: s.url ?? s,
        token,
        region: s.region,
        appIds: s.appIds,
        weight: s.weight,
        maxSessions: s.maxSessions,
      };
    },
  );
  if (stations.length === 0 && cfg.defaultStationUrl) {
    const token = isBundledStationUrl(cfg.defaultStationUrl) ? cfg.localStationToken : cfg.stationToken;
    stations.push({ id: 'default', url: cfg.defaultStationUrl, ...(token ? { token } : {}) });
  }
  return stations;
}

/**
 * Build an AdapterLogger that delegates to Teros's pino-based logger.
 */
function createBridgeLogger(): AdapterLogger {
  return {
    debug: (msg, data) => log.debug(data ?? {}, msg),
    info: (msg, data) => log.info(data ?? {}, msg),
    warn: (msg, data) => log.warn(data ?? {}, msg),
    error: (msg, data) => log.error(data ?? {}, msg),
  };
}

// ---------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------

/**
 * Drop-in replacement for McaManager that routes everything through
 * the Agent Apps adapter.
 *
 * McaToolExecutor calls methods on this class exactly as it would on
 * McaManager. The bridge translates between Teros-specific types
 * (ToolDefinition, ManagedMca, HealthCheckResult) and the adapter's
 * generic types (RawToolDefinition, ToolCallResult, InstanceHealth).
 */
export class AgentAppsBridge implements StationAccess {
  private adapter: AgentAppsManager;
  private mcaService: McaService;
  private localManager?: McaManager;
  /** appId → its mcaId, name and owning workspace, as last read from its app document. */
  private appRouting = new Map<string, AppRouting>();
  private callbackHandlers: CallbackHandlers;
  private staticToolsCache = new Map<string, StaticToolDefinition[]>();
  /** Maps sanitized tool name → { appId, originalName } for all registered apps */
  private toolIndex = new Map<string, { appId: string; mcaId: string; originalName: string }>();
  /**
   * toolCallId → the Approval the Station raised for that call, until the
   * person allows or denies it on the tool's card (AASTN-REQ-7).
   */
  private pendingApprovals = new Map<string, PendingStationApproval>();

  private readonly db: Db;

  constructor(db: Db, config: AgentAppsBridgeConfig) {
    this.db = db;
    this.mcaService = new McaService(db);
    this.localManager = config.localManager;
    this.callbackHandlers = new CallbackHandlers({
      db,
      logger: createBridgeLogger(),
    });

    const adapterConfig: AgentAppsConfig = {
      stations: config.stations,
      globalToken: config.globalToken,
      host: { ...TEROS_HOST },
      capabilities: { ...TEROS_HOST_CAPABILITIES },
      timeouts: { toolCallMs: config.toolCallTimeoutMs ?? 60_000 },
      logger: createBridgeLogger(),
    };

    this.adapter = new AgentAppsManager(adapterConfig);

    // Forward adapter events to Sentry/logging
    this.adapter.onEvent((event) => {
      if (event.type === 'session:error' || event.type === 'station:unhealthy') {
        log.error(event as any, `Adapter event: ${event.type}`);
      } else {
        log.debug(event as any, `Adapter event: ${event.type}`);
      }
    });

    // Fire-and-forget initialization
    this.adapter.initialize().then(({ ok, failed }) => {
      log.info({ ok, failed }, 'Stations initialized');
      if (failed.length > 0) {
        log.warn({ failed }, 'Some stations failed to initialize');
      }
    }).catch((err) => {
      log.error({ err }, 'Station initialization failed');
      reportError(err, { area: 'AgentAppsBridge.initialize' });
    });
  }

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------

  /**
   * Check if an app is served by a remote Station (as opposed to a local MCA).
   * An app is remote when it has tools in the static cache (populated by
   * Station announcements or previous fetches).
   */
  private isRemoteApp(mcaId: string): boolean {
    return this.staticToolsCache.has(mcaId);
  }

  /**
   * Whether a call for this app goes to a Station: a Station serves the app.
   *
   * @spec AAHOST-REQ-3
   */
  private async routesToStation(
    app: AppRouting,
  ): Promise<boolean> {
    this.appRouting.set(app.appId, {
      appId: app.appId,
      mcaId: app.mcaId,
      name: app.name,
      ownerId: app.ownerId,
      ...(app.movedFrom ? { movedFrom: app.movedFrom } : {}),
    });
    return this.isRemoteApp(app.mcaId);
  }

  // ---------------------------------------------------------------------------
  // Public API (matches McaManager's surface used by McaToolExecutor)
  // ---------------------------------------------------------------------------

  async registerApp(appId: string): Promise<ManagedMca | null> {
    const app = await this.mcaService.getApp(appId);
    if (!app) {
      // Not in catalog — try local manager
      if (this.localManager) return this.localManager.registerApp(appId);
      log.warn({ appId }, 'Cannot register app, not found');
      return null;
    }

    // Not served by a Station — local manager
    if (!(await this.routesToStation(app))) {
      if (this.localManager) return this.localManager.registerApp(appId);
      log.warn({ appId }, 'Cannot register app, not routed to a Station and no local manager');
      return null;
    }

    try {
      const own = await this.ownAppInstallTools(app);
      if (own) {
        const converted = this.convertAndIndex(own.tools, app.name, appId, own.reportedId);
        return this.buildManagedMca(appId, app.mcaId, app.name, converted.tools, converted.mapping, 'standby');
      }

      // Warmup the session (or just register tools if we have them cached)
      const tools = this.servedTools(app.mcaId);
      if (tools.length > 0) {
        const converted = this.convertAndIndex(tools, app.name, appId, app.mcaId);
        return this.buildManagedMca(appId, app.mcaId, app.name, converted.tools, converted.mapping, 'standby');
      }

      // No cached tools — try to fetch from station
      const rawTools = await this.adapter.listTools(appId);
      const converted = this.convertRawAndIndex(rawTools, app.name, appId, app.mcaId);

      // Also cache as static tools for future use
      this.setStaticToolsFromRaw(app.mcaId, rawTools);

      return this.buildManagedMca(appId, app.mcaId, app.name, converted.tools, converted.mapping, 'ready');
    } catch (error: any) {
      log.error({ err: error, appId }, 'Failed to register app via Agent Apps');
      reportError(error, { area: 'AgentAppsBridge.registerApp', extra: { appId } });
      return null;
    }
  }

  async getOrSpawn(appId: string): Promise<ManagedMca> {
    const app = await this.mcaService.getApp(appId);
    if (!app) {
      if (this.localManager) return this.localManager.getOrSpawn(appId);
      throw new Error(`App not found: ${appId}`);
    }

    if (!(await this.routesToStation(app))) {
      if (this.localManager) return this.localManager.getOrSpawn(appId);
      throw new Error(`App not found: ${appId}`);
    }

    const session = await this.adapter.warmup(appId);
    const own = await this.ownAppInstallTools(app);
    if (own) {
      this.setStaticToolsFromRaw(app.mcaId, session.tools);
      const converted = this.convertAndIndex(own.tools, app.name, appId, own.reportedId);
      return this.buildManagedMca(appId, app.mcaId, app.name, converted.tools, converted.mapping, 'ready');
    }
    const converted = this.convertRawAndIndex(session.tools, app.name, appId, app.mcaId);
    this.setStaticToolsFromRaw(app.mcaId, session.tools);

    return this.buildManagedMca(appId, app.mcaId, app.name, converted.tools, converted.mapping, 'ready');
  }

  async executeTool(
    toolName: string,
    input: Record<string, any>,
    context?: {
      agentId?: string;
      channelId?: string;
      appId?: string;
      userId?: string;
      workspaceId?: string;
      userDisplayName?: string;
      userAvatarUrl?: string;
      signal?: AbortSignal;
      /** The id of this tool call: an Approval the Station raises for it is kept under it. */
      toolCallId?: string;
      /** The person allowed this call on its card: run it with its Approval. @spec AASTN-REQ-7 */
      hostApproved?: boolean;
      /** Who made the call: a UI sends `{ kind: 'ui', ... }`. @spec AAUI-REQ-3 */
      origin?: CallOrigin;
      /** The answer is for a program or a window (app.execute-tool), not for the model: skip the 200K LLM-context truncation. */
      skipTruncation?: boolean;
      /** A call the kernel makes itself, not an agent's tool call: a moved MCA runs it locally. @spec AASTN-REQ-18 */
      kernelCall?: boolean;
    },
  ): Promise<{
    output: string;
    isError: boolean;
    mcaId: string;
    attachments?: Array<{ url: string; mime: string; filename?: string }>;
    /** The tool's typed result (agentapps IFACE-REQ-10). @spec AAUI-REQ-3 */
    structuredContent?: unknown;
    /** The Station asks for the person's approval: the call did not run. @spec AASTN-REQ-7 */
    approvalRequired?: { approvalId: string; expiresAt: string };
  }> {
    // Resolve tool → app
    const indexed = this.toolIndex.get(toolName);
    const appId = context?.appId ?? indexed?.appId;

    const notFound = {
      output: `Error: Tool '${toolName}' not found. The app may not be installed.`,
      isError: true,
      mcaId: 'unknown',
    };

    // Not routed to a Station (no app, or not served by one) — local manager,
    // exactly as without the bridge. A call that then fails on the Station is
    // NOT retried here.
    const app = appId ? await this.appForRouting(appId) : null;
    if (!appId || !app || !(await this.routesToStation(app))) {
      if (this.localManager) return this.localManager.executeTool(toolName, input, context);
      return notFound;
    }

    // The listing may have gone to the local manager (e.g. a user override on a
    // workspace that is off): index the Station's tools for this app on demand.
    const target = indexed?.appId === app.appId ? indexed : await this.indexStationTool(app, toolName);
    const originalToolName = target?.originalName ?? toolName;
    const mcaId = target?.mcaId ?? 'unknown';

    // AAUI-REQ-3: only the app's own UI calls it; to anybody else it does not exist.
    const called = this.servedTools(app.mcaId).find((t) => t.name === originalToolName);
    if (called && !isForAgents(called) && context?.origin?.kind !== 'ui') return notFound;
    if (called && context?.origin?.kind === 'ui' && !isForAppUi(called)) {
      return { output: `Error: Tool '${toolName}' cannot be called from the app's UI.`, isError: true, mcaId: app.mcaId };
    }
    if (context?.userId && (await this.mcaService.isReadOnlyMemberOfApp(app, context.userId))) {
      const curated = this.curatedReaderHint(app.mcaId, originalToolName);
      const installed = curated.readOnly ? null : await this.mcaService.getApp(app.appId);
      const facts = installed ? await this.mcaService.readerAppFacts(installed, context.userId, curated.mcaId) : undefined;
      if (!readerMayRun({ ...curated, tool: originalToolName, ...facts })) {
        return { output: `Error: ${readOnlyMemberMessage(`the tool '${toolName}'`)}`, isError: true, mcaId: app.mcaId };
      }
    }

    // An app with tools of its own is the replacement only on the installation
    // the move made; installed for itself, it runs only its own tools.
    const move = mcaMoveByAppId(app.mcaId);
    const ownInstall = move?.ownTools !== undefined && app.movedFrom !== move.mcaId;
    if (ownInstall && !move?.ownTools?.includes(originalToolName)) return notFound;

    // AASTN-REQ-18: a call the kernel makes itself (memory hooks, context
    // prehooks, flows) to a moved MCA runs in the MCA app through the local
    // manager, as before the move; only agents' tool calls go to the Station.
    if (move && !ownInstall && context?.kernelCall && !move.ownTools?.includes(originalToolName)) {
      const local = await this.runKernelCallInMca(move.mcaId, app, originalToolName, input, context);
      if (local) return local;
    }

    // AASTN-REQ-18: a moved MCA's replacement gets a one-time relay id as the
    // call's requestId; a `relay` app hands it back to run the call in the MCA.
    const relayId = move && !ownInstall
      ? issueMcaRelayTicket({
          mcaId: move.mcaId,
          ownerId: app.ownerId,
          replacementAppId: app.appId,
          tool: originalToolName,
          userId: context?.userId,
          agentId: context?.agentId,
          channelId: context?.channelId,
          workspaceId: context?.workspaceId,
          userDisplayName: context?.userDisplayName,
          userAvatarUrl: context?.userAvatarUrl,
          signal: context?.signal,
          skipTruncation: context?.skipTruncation,
        })
      : undefined;

    try {
      const relayed = (outcome: McaRelayOutcome) => ({ ...outcome, mcaId });
      // AASTN-REQ-7: a call the person allowed runs with its Approval.
      let approvalId: string | undefined;
      if (context?.hostApproved) {
        const approved = await this.approvePending(toolName, context.toolCallId);
        if (approved && 'output' in approved) return { ...approved, mcaId };
        approvalId = approved?.approvalId;
      }

      const result = await this.adapter.callTool(
        appId,
        originalToolName,
        input,
        {
          installationId: appId,
          userId: context?.userId,
          // The Session runs in the workspace that owns the app (AASTN-REQ-5).
          workspaceId: app.ownerId,
          channelId: context?.channelId,
          agentId: context?.agentId,
          userDisplayName: context?.userDisplayName,
          userAvatarUrl: context?.userAvatarUrl,
          ...(approvalId ? { approvalId } : {}),
          ...(context?.origin ? { origin: context.origin } : {}),
          ...(relayId ? { requestId: relayId } : {}),
        },
        context?.signal,
      ).catch(async (error) => {
        // The Station gave up waiting (its own limit) on a call that was
        // relayed: the MCA's answer is still coming, under the MCA's limits.
        if (!relayId || !relayedOutcome(relayId)) throw error;
        return null;
      });

      // AASTN-REQ-18: a relayed call answers what the MCA answered (text,
      // error flag, attachments), whatever the Station made of it.
      const relayOutcome = relayId ? relayedOutcome(relayId) : undefined;
      if (relayOutcome) return relayed(await relayOutcome);
      if (!result) throw new Error('the Station gave no answer');

      // A call the person allowed, asked about again (its Policy changed, or
      // Teros allowed it on its own card with no Approval): not run.
      if (result.approvalRequired && context?.hostApproved) {
        return {
          output: `Not run: the Station asks again for approval of '${toolName}'. Call the tool again to be asked.`,
          isError: true,
          mcaId,
        };
      }

      // AASTN-REQ-7: the Station asks; the person answers on the tool's card.
      if (result.approvalRequired && context?.toolCallId) {
        this.pendingApprovals.set(context.toolCallId, {
          ...result.approvalRequired,
          appId,
          workspaceId: app.ownerId,
        });
        return {
          output: result.output,
          isError: false,
          mcaId,
          approvalRequired: result.approvalRequired,
        };
      }

      const output = truncateToolOutput(result.output, toolName, appId, context?.skipTruncation);

      return {
        output,
        isError: !result.success,
        mcaId,
        ...(result.attachments ? { attachments: result.attachments } : {}),
        ...(result.structuredContent !== undefined
          ? { structuredContent: result.structuredContent }
          : {}),
      };
    } catch (error: any) {
      log.error({ err: error, toolName, appId }, 'Tool execution failed');
      reportError(error, { area: 'AgentAppsBridge.executeTool', extra: { toolName, appId } });
      return {
        output: `Error executing tool '${toolName}': ${error.message}`,
        isError: true,
        mcaId,
      };
    } finally {
      if (relayId) releaseMcaRelayTicket(relayId);
    }
  }

  /**
   * Run a call a `relay` app of the Station handed back with its relay id:
   * the id is taken once, and the call runs in the Workspace's parked MCA app
   * through the local MCA manager, as the user, agent and channel the bridge
   * issued the id for. Null when the id is unknown, expired or already used;
   * an id issued for another tool answers an error. Either way nothing runs.
   *
   * @spec AASTN-REQ-18
   */
  runMcaRelay(relayId: string, tool: string, args: Record<string, unknown>): Promise<McaRelayOutcome> | null {
    return takeMcaRelayTicket(relayId, async (ticket) => {
      if (ticket.tool !== tool) {
        return { output: `Error: relay id issued for '${ticket.tool}', not '${tool}'`, isError: true, mcaId: ticket.mcaId };
      }
      return this.runInParkedMca(ticket, args);
    });
  }

  /**
   * A kernel call to a moved MCA's replacement, run in the Workspace's MCA app
   * through the local manager. Null when there is no MCA app to run it in
   * (a `handlers` move in a Workspace that never had the MCA): the Station
   * answers it then.
   *
   * @spec AASTN-REQ-18
   */
  private async runKernelCallInMca(
    mcaId: string,
    app: AppRouting,
    tool: string,
    args: Record<string, unknown>,
    context: { userId?: string; agentId?: string; channelId?: string; workspaceId?: string; userDisplayName?: string; userAvatarUrl?: string; signal?: AbortSignal },
  ): Promise<McaRelayOutcome | null> {
    if (!this.localManager) return null;
    const hasMcaApp = (await this.mcaService.listAppsByOwner(app.ownerId, 'workspace')).some((a) => a.mcaId === mcaId);
    if (!hasMcaApp) return null;
    return this.runInParkedMca(
      {
        mcaId,
        ownerId: app.ownerId,
        replacementAppId: app.appId,
        tool,
        userId: context.userId,
        agentId: context.agentId,
        channelId: context.channelId,
        workspaceId: context.workspaceId,
        userDisplayName: context.userDisplayName,
        userAvatarUrl: context.userAvatarUrl,
        signal: context.signal,
      },
      args,
    );
  }

  private async runInParkedMca(ticket: McaRelayTicket, args: Record<string, unknown>): Promise<McaRelayOutcome> {
    const unavailable = (why: string): McaRelayOutcome => ({
      output: `Error: Cannot execute tool '${ticket.tool}'. ${why}`,
      isError: true,
      mcaId: ticket.mcaId,
    });
    if (!this.localManager) return unavailable('No MCA manager runs here.');
    const apps = (await this.mcaService.listAppsByOwner(ticket.ownerId, 'workspace'))
      .filter((a) => a.mcaId === ticket.mcaId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    // AASTN-REQ-20: a replacement made for one installed app runs in that app.
    const relayOf = (await this.mcaService.getApp(ticket.replacementAppId))?.relayOf;
    const parked = relayOf
      ? apps.find((a) => a.appId === relayOf)
      : (apps.find((a) => isParkedName(a.name)) ?? apps[0]);
    if (!parked) return unavailable(`The workspace has no ${ticket.mcaId} app${relayOf ? ` ${relayOf}` : ''}.`);
    const managed = await this.localManager.registerApp(parked.appId);
    if (!managed) return unavailable(`The app '${parked.name}' could not be registered.`);
    const toolName =
      [...managed.toolNameMapping].find(([, original]) => original === ticket.tool)?.[0] ??
      `${managed.appName}_${ticket.tool.replace(/_/g, '-')}`;
    const outcome = await this.localManager.executeTool(toolName, args, {
      appId: parked.appId,
      userId: ticket.userId,
      agentId: ticket.agentId,
      channelId: ticket.channelId,
      workspaceId: ticket.workspaceId,
      userDisplayName: ticket.userDisplayName,
      userAvatarUrl: ticket.userAvatarUrl,
      signal: ticket.signal,
      ...(ticket.skipTruncation ? { skipTruncation: true } : {}),
    });
    return {
      output: outcome.output,
      isError: outcome.isError,
      mcaId: ticket.mcaId,
      ...(outcome.attachments ? { attachments: outcome.attachments } : {}),
    };
  }

  /**
   * Approve the Approval of the call the person allowed. An Approval that
   * expired is not approved and the call is not run.
   *
   * @spec AASTN-REQ-7
   */
  private async approvePending(
    toolName: string,
    toolCallId: string | undefined,
  ): Promise<{ approvalId: string } | { output: string; isError: true } | null> {
    // No Approval was raised for this call (Teros asked on its own, e.g. the
    // Teros Guard): it is called as is and the Station decides.
    const pending = toolCallId ? this.pendingApprovals.get(toolCallId) : undefined;
    if (!pending || !toolCallId) return null;
    this.pendingApprovals.delete(toolCallId);
    if (Date.parse(pending.expiresAt) <= Date.now()) {
      return { output: stationApprovalExpiredOutput(toolName), isError: true };
    }
    const decided = await this.adapter.decideApproval(
      pending.appId,
      pending.workspaceId,
      pending.approvalId,
      'approve',
    );
    if (!decided) return { output: stationApprovalExpiredOutput(toolName), isError: true };
    return { approvalId: pending.approvalId };
  }

  /**
   * The person denied a call the Station asked about: send the deny.
   *
   * @spec AASTN-REQ-7
   */
  async denyStationApproval(toolCallId: string): Promise<void> {
    const pending = this.pendingApprovals.get(toolCallId);
    if (!pending) return;
    this.pendingApprovals.delete(toolCallId);
    await this.adapter.decideApproval(pending.appId, pending.workspaceId, pending.approvalId, 'deny');
  }

  /**
   * Whether this app's calls go to a Station now (a Station serves it): then
   * the Station, not Teros, decides its permissions.
   *
   * @spec AASTN-REQ-6
   * @spec AASTN-REQ-7
   */
  async routesThroughStation(appId: string, _userId?: string): Promise<boolean> {
    const app = await this.appForRouting(appId);
    return app ? this.routesToStation(app) : false;
  }

  // ---------------------------------------------------------------------------
  // UI (agentapps IFACE)
  // ---------------------------------------------------------------------------

  /**
   * The `ui` section of an installed app's manifest; `null` when the app has
   * none or is not served by a Station.
   *
   * @spec AAUI-REQ-2
   */
  async getAppUiManifest(appId: string, _userId?: string): Promise<Record<string, unknown> | null> {
    const app = await this.appForRouting(appId);
    if (!app || !(await this.routesToStation(app))) return null;
    return this.adapter.fetchUiManifest(appId, app.mcaId, app.ownerId);
  }

  /**
   * An installed app's UI with the files of its web build; `null` when the
   * app has none or is not served by a Station.
   *
   * @spec AAUI-REQ-1
   */
  async getAppUi(appId: string, _userId?: string): Promise<AppUiBundle | null> {
    const app = await this.appForRouting(appId);
    if (!app || !(await this.routesToStation(app))) return null;
    return this.adapter.fetchUi(appId, app.mcaId, app.ownerId);
  }

  // ---------------------------------------------------------------------------
  // Bindings (AASTN-REQ-15)
  // ---------------------------------------------------------------------------

  /**
   * What an installed app requires of other apps; null when no Station serves
   * it. A Station that does not answer is an error, not "nothing".
   *
   * @spec AASTN-REQ-15
   */
  async getAppRequirements(appId: string, _userId?: string): Promise<AppRequirement[] | null> {
    const app = await this.appForRouting(appId);
    if (!app || !(await this.routesToStation(app))) return null;
    const manifest = await this.adapter.fetchManifest(appId, app.mcaId, app.ownerId);
    if (!manifest) throw new Error(`No Station gives the manifest of ${app.mcaId}`);
    return requirementsOf(manifest);
  }

  /** @spec APPDEP-REQ-1 */
  async stationManifest(stationId: string, stationAppId: string): Promise<Record<string, unknown> | null> {
    return this.adapter.fetchStationManifest(stationId, stationAppId);
  }

  /** @spec AASTN-REQ-15 */
  async stationIdOf(appId: string): Promise<string> {
    const app = await this.appForRouting(appId);
    return this.adapter.stationIdOf(appId, app?.ownerId);
  }

  // ---------------------------------------------------------------------------
  // Agents' Policies in the Station (AASTN-REQ-6)
  // ---------------------------------------------------------------------------

  /** @spec AASTN-REQ-6 */
  servesApp(mcaId: string): boolean {
    return this.isRemoteApp(mcaId);
  }

  /**
   * Create the agent's Policy before its first call (a Policy it already has,
   * for another Station app, is kept) and give it the installation's
   * permissions: one Rule per tool it has no Rule for yet. What the person set
   * (a Rule on the tool, or one on all the installation's tools) is kept.
   * A tool without a Rule asks.
   *
   * @spec AASTN-REQ-6
   */
  async ensureAgentPolicy(agentId: string, app: StationAppRef): Promise<void> {
    let permissions: Record<string, ToolPermission> = {};
    try {
      permissions = await this.installationPermissions(app);
    } catch (err) {
      // Without the tools (Station down) the agent still gets its Policy: every tool asks.
      log.warn({ err, appId: app.appId }, 'Could not read the installation permissions; every tool asks');
    }
    const seed = Object.entries(permissions).map(([name, permission]): StationRule => {
      const tool = this.stationToolName(app, name);
      return { id: ruleId(app.appId, tool), installation: app.appId, tool, effect: effectOf(permission) };
    });

    const existing = await this.adapter.getAgentPolicy(app.appId, app.ownerId, agentId);
    if (!existing) {
      await this.adapter.putAgentPolicy(app.appId, app.ownerId, agentId, { rules: seed, defaultEffect: 'ask' });
      return;
    }
    const own = existing.rules.filter((r) => r.installation === app.appId);
    if (own.some((r) => r.tool === '*')) return;
    const missing = seed.filter((rule) => !own.some((r) => r.tool === rule.tool));
    if (missing.length === 0) return;
    await this.adapter.putAgentPolicy(app.appId, app.ownerId, agentId, { rules: [...existing.rules, ...missing] });
  }

  /**
   * Every agent with access to a Station app gets the installation's
   * permissions (ensureAgentPolicy). Run at boot so installations made before
   * the seed existed stop asking for harmless tools. One failure is logged and
   * the rest go on.
   *
   * @spec AASTN-REQ-6
   */
  async syncAllPolicies(): Promise<void> {
    const grants = await this.db
      .collection<{ agentId: string; appId: string }>('agent_app_access')
      .find({}, { projection: { agentId: 1, appId: 1 } })
      .toArray();
    for (const grant of grants) {
      const app = await this.mcaService.getApp(grant.appId);
      if (!app || !this.servesApp(app.mcaId)) continue;
      try {
        await this.ensureAgentPolicy(grant.agentId, app);
      } catch (err) {
        log.warn({ err, appId: grant.appId, agentId: grant.agentId }, 'Could not sync the agent Policy');
      }
    }
  }

  /**
   * The installation's permission per tool (`apps.permissions`): what the
   * permissions panel shows and what every agent's Policy gets. The first
   * time, it is seeded from the tools' annotations (agentAppSeedPermission);
   * a tool a later version of the app adds is seeded then.
   *
   * @spec AASTN-REQ-6
   */
  private async installationPermissions(app: StationAppRef): Promise<Record<string, ToolPermission>> {
    const row = await this.mcaService.getApp(app.appId);
    const stored = row?.permissions?.tools;
    if (row && stored && Object.keys(stored).length > 0) {
      try {
        return await this.withNewTools(app, row, stored);
      } catch (err) {
        log.warn({ err, appId: app.appId }, 'Could not add the permissions of the new tools; the stored ones are used');
        return stored;
      }
    }
    let tools = this.stationTools(app.mcaId);
    if (tools.length === 0) {
      this.setStaticToolsFromRaw(app.mcaId, await this.adapter.listTools(app.appId));
      tools = this.stationTools(app.mcaId);
    }
    // AASTN-REQ-18: an app with tools of its own seeds what this installation lists.
    const own = await this.ownAppInstallTools({ ...app, ...(row?.movedFrom ? { movedFrom: row.movedFrom } : {}) });
    if (own) tools = own.tools;
    if (tools.length === 0) return {};
    const seeded: Record<string, ToolPermission> = {};
    for (const t of tools) {
      seeded[t.name] = agentAppSeedPermission(t.annotations as Record<string, unknown> | undefined);
    }
    await this.mcaService.updateAppPermissions(app.appId, { tools: seeded, defaultPermission: 'ask' });
    return seeded;
  }

  /**
   * The stored permissions plus one for each tool the app has gained since: the
   * one it would get in a new installation or, when the person set every tool at
   * once, that same permission. What is stored is never changed.
   *
   * @spec AASTN-REQ-6
   */
  private async withNewTools(
    app: StationAppRef,
    row: { movedFrom?: string; permissions?: { defaultPermission?: ToolPermission } },
    stored: Record<string, ToolPermission>,
  ): Promise<Record<string, ToolPermission>> {
    const served = this.stationTools(app.mcaId);
    // Not listed yet (Station down): nothing is known to be new.
    if (served.length === 0) return stored;
    const own = await this.ownAppInstallTools({ ...app, ...(row.movedFrom ? { movedFrom: row.movedFrom } : {}) });
    const known = new Set(Object.keys(stored).map(normalizeToolName));
    const added = (own?.tools ?? served).filter((t) => !known.has(normalizeToolName(t.name)) && !isPrivateTool(t.name));
    if (added.length === 0) return stored;

    const byDefault = row.permissions?.defaultPermission ?? 'ask';
    const setForAll = byDefault !== 'ask' || Object.values(stored).every((p) => p === 'ask');
    const tools = { ...stored };
    for (const t of added) {
      tools[t.name] = setForAll
        ? byDefault
        : agentAppSeedPermission(t.annotations as Record<string, unknown> | undefined);
    }
    await this.mcaService.updateAppPermissions(app.appId, { tools, defaultPermission: byDefault });
    log.info({ appId: app.appId, mcaId: app.mcaId, added: added.map((t) => t.name) }, 'New tools got their permission');
    return tools;
  }

  /** Keep `apps.permissions` (the panel) equal to what Teros wrote to the Policies. */
  private async mirrorPermissions(
    app: StationAppRef,
    change: (tools: Record<string, ToolPermission>) => { tools: Record<string, ToolPermission>; defaultPermission?: ToolPermission },
  ): Promise<void> {
    const current = (await this.mcaService.getApp(app.appId))?.permissions;
    const next = change({ ...(current?.tools ?? {}) });
    await this.mcaService.updateAppPermissions(app.appId, {
      tools: next.tools,
      defaultPermission: next.defaultPermission ?? current?.defaultPermission ?? 'ask',
    });
  }

  /** Remove the agent's Rules on the installation. @spec AASTN-REQ-6 */
  async removeAgentInstallation(agentId: string, app: StationAppRef): Promise<void> {
    const policy = await this.adapter.getAgentPolicy(app.appId, app.ownerId, agentId);
    if (!policy) return;
    const rules = policy.rules.filter((r) => r.installation !== app.appId);
    if (rules.length === policy.rules.length) return;
    await this.adapter.putAgentPolicy(app.appId, app.ownerId, agentId, { rules });
  }

  /** Delete the agent's whole Policy. @spec AASTN-REQ-6 */
  async deleteAgentPolicy(agentId: string, app: StationAppRef): Promise<void> {
    await this.adapter.deleteAgentPolicy(app.appId, app.ownerId, agentId);
  }

  /**
   * A tool's permission on an installation, as the Rule
   * `{ installation, tool, effect }` in the Policy of each agent given
   * (`forbid` is `deny`).
   *
   * @spec AASTN-REQ-6
   */
  async setToolPermission(
    app: StationAppRef,
    toolName: string,
    permission: ToolPermission,
    agentIds: string[],
  ): Promise<void> {
    const tool = this.stationToolName(app, toolName);
    const rule: StationRule = {
      id: ruleId(app.appId, tool),
      installation: app.appId,
      tool,
      effect: effectOf(permission),
    };
    await this.rewriteRules(app, agentIds, (rules) => [...rules.filter((r) => r.id !== rule.id), rule]);
    await this.mirrorPermissions(app, (tools) => ({ tools: { ...tools, [tool]: permission } }));
  }

  /**
   * Every tool of the installation at one permission: one Rule on all its
   * tools replaces the agent's Rules on the installation.
   *
   * @spec AASTN-REQ-6
   */
  async setAllToolPermissions(app: StationAppRef, permission: ToolPermission, agentIds: string[]): Promise<void> {
    const rule: StationRule = {
      id: ruleId(app.appId, '*'),
      installation: app.appId,
      tool: '*',
      effect: effectOf(permission),
    };
    await this.rewriteRules(app, agentIds, (rules) => [...rules.filter((r) => r.installation !== app.appId), rule]);
    await this.mirrorPermissions(app, (tools) => ({
      tools: Object.fromEntries(Object.keys(tools).map((name) => [name, permission])),
      defaultPermission: permission,
    }));
  }

  private async rewriteRules(
    app: StationAppRef,
    agentIds: string[],
    change: (rules: StationRule[]) => StationRule[],
  ): Promise<void> {
    for (const agentId of agentIds) {
      const policy = await this.adapter.getAgentPolicy(app.appId, app.ownerId, agentId);
      if (!policy) {
        throw new Error(`Agent ${agentId} has no Policy in the Station for app ${app.appId}`);
      }
      await this.adapter.putAgentPolicy(app.appId, app.ownerId, agentId, { rules: change(policy.rules) });
    }
  }

  /** The Station's name of a tool Teros names `<app>_<tool>` or `<tool>`. */
  private stationToolName(app: StationAppRef, toolName: string): string {
    const short = toolName.includes('_') ? toolName.split('_').slice(1).join('_') : toolName;
    const indexed =
      this.toolIndex.get(`${app.name}_${short}`) ?? this.toolIndex.get(toolName);
    if (indexed) return indexed.originalName;
    const known = this.stationTools(app.mcaId).find(
      (t) => normalizeToolName(t.name) === short || t.name === short,
    );
    return known?.name ?? short;
  }

  getMcaIdForTool(toolName: string): string | undefined {
    return this.toolIndex.get(toolName)?.mcaId ?? this.localManager?.getMcaIdForTool(toolName);
  }

  private curatedReaderHint(catalogOrMcaId: string, tool: string): { mcaId: string; readOnly: boolean } {
    const mcaId = mcaMoveByAppId(catalogOrMcaId)?.mcaId ?? catalogOrMcaId;
    const curatedApp = (STATION_TOOLS as CuratedStationTools)[catalogOrMcaId];
    const declared = curatedApp
      ? curatedApp.tools.find((t) => t.name === tool)
      : this.localManager?.getStaticToolsForMca(mcaId).find((t) => t.name === tool);
    return { mcaId, readOnly: declared?.annotations?.readOnlyHint === true };
  }

  readerToolFacts(toolName: string): { mcaId?: string; tool: string; readOnly: boolean } | undefined {
    const indexed = this.toolIndex.get(toolName);
    if (!indexed) return this.localManager?.readerToolFacts(toolName);
    return { ...this.curatedReaderHint(indexed.mcaId, indexed.originalName), tool: indexed.originalName };
  }

  async getToolsForApp(appId: string, options?: ToolsForAppOptions): Promise<{
    tools: ToolDefinition[];
    status: 'ready' | 'standby' | 'error' | 'disabled';
    error?: string;
  }> {
    const app = await this.mcaService.getApp(appId);
    if (!app) {
      if (this.localManager) return this.localManager.getToolsForApp(appId);
      return { tools: [], status: 'error', error: `App not found: ${appId}` };
    }

    // Not served by a Station — local manager
    if (!(await this.routesToStation(app))) {
      if (this.localManager) return this.localManager.getToolsForApp(appId);
      return { tools: [], status: 'error', error: `App not found: ${appId}` };
    }

    const own = await this.ownAppInstallTools(app).catch((error: Error) => error);
    if (own instanceof Error) return { tools: [], status: 'error', error: own.message };
    if (own) {
      const { tools } = this.convertAndIndex(own.tools, app.name, appId, own.reportedId, options?.forUi);
      return { tools, status: 'standby' };
    }

    // Try cached static tools first
    const staticTools = this.servedTools(app.mcaId);
    if (staticTools.length > 0) {
      const { tools } = this.convertAndIndex(staticTools, app.name, appId, app.mcaId, options?.forUi);
      return { tools, status: 'standby' };
    }

    // Fetch from station
    try {
      const rawTools = await this.adapter.listTools(appId);
      const { tools } = this.convertRawAndIndex(rawTools, app.name, appId, app.mcaId, options?.forUi);
      this.setStaticToolsFromRaw(app.mcaId, rawTools);
      return { tools, status: 'ready' };
    } catch (error: any) {
      return { tools: [], status: 'error', error: error.message };
    }
  }

  async checkHealth(appId: string, forceSpawn = true): Promise<HealthCheckResult> {
    if (!forceSpawn && !this.adapter.hasSession(appId)) {
      return { status: 'not_ready', message: 'No active session', checkedAt: new Date() };
    }
    const health = await this.adapter.checkInstanceHealth(appId);
    return {
      status: health.status,
      message: health.message,
      issues: health.issues as any,
      version: health.version,
      uptime: health.uptime,
      checkedAt: health.checkedAt,
    };
  }

  getHealth(appId: string): HealthCheckResult | undefined {
    const session = this.adapter.getSession(appId);
    return session ? { status: 'ready', checkedAt: new Date() } : undefined;
  }

  async checkAllHealth(forceSpawn = false): Promise<Map<string, HealthCheckResult>> {
    const sessions = this.adapter.getAllSessions();
    const results = new Map<string, HealthCheckResult>();
    for (const s of sessions) {
      results.set(s.appId, await this.checkHealth(s.appId, forceSpawn));
    }
    return results;
  }

  updateHealthFromWebSocket(appId: string, status: SharedHealthStatus, issues?: HealthIssue[]): void {
    // Remote apps manage health through the Agent Apps protocol.
    // Local apps use WebSocket health updates.
    this.localManager?.updateHealthFromWebSocket(appId, status, issues);
  }

  getCachedHealthIfNotReady(appId: string): HealthCheckResult | null {
    return this.localManager?.getCachedHealthIfNotReady(appId) ?? null;
  }

  // ---------------------------------------------------------------------------
  // Static tools cache (for McaBootSync compatibility)
  // ---------------------------------------------------------------------------

  invalidateStaticToolsCache(mcaId: string): void {
    this.staticToolsCache.delete(mcaId);
  }

  /** The tools agents are offered: a tool only the app's own UI may call is left out. @spec AAUI-REQ-3 */
  getStaticToolsForMca(mcaId: string): StaticToolDefinition[] {
    if (!this.isRemoteApp(mcaId)) return this.localManager?.getStaticToolsForMca(mcaId) ?? [];
    return this.stationTools(mcaId);
  }

  private stationTools(mcaId: string): StaticToolDefinition[] {
    return this.servedTools(mcaId).filter(isForAgents);
  }

  /** Every tool the Station serves for the app, those only its UI may call included. */
  private servedTools(mcaId: string): StaticToolDefinition[] {
    return this.staticToolsCache.get(mcaId) ?? [];
  }

  setStaticToolsForMca(mcaId: string, tools: StaticToolDefinition[]): void {
    this.staticToolsCache.set(mcaId, tools);
  }

  servedAppIds(): string[] {
    return [...this.staticToolsCache].filter(([, tools]) => tools.length > 0).map(([mcaId]) => mcaId).sort();
  }

  // ---------------------------------------------------------------------------
  // Connection manager (compatibility stubs)
  // ---------------------------------------------------------------------------

  setConnectionManager(cm: McaConnectionManager): void {
    this.localManager?.setConnectionManager(cm);
  }

  getConnectionManager(): McaConnectionManager | undefined {
    return this.localManager?.getConnectionManager();
  }

  getContainerManager(): any {
    return this.localManager?.getContainerManager() ?? null;
  }

  getMcaPort(mcaId: string): number | undefined {
    return this.localManager?.getMcaPort(mcaId);
  }

  // ---------------------------------------------------------------------------
  // Teros Remote and container recycling: local MCAs only
  // ---------------------------------------------------------------------------

  setRemoteGateway(gateway: RemoteDeviceGateway): void {
    this.localManager?.setRemoteGateway(gateway);
  }

  getRemoteGateway(): RemoteDeviceGateway | undefined {
    return this.localManager?.getRemoteGateway();
  }

  setTransferService(service: RemoteTransferService): void {
    this.localManager?.setTransferService(service);
  }

  setRemoteOfflineNotifier(notifier: RemoteOfflineNotifier): void {
    this.localManager?.setRemoteOfflineNotifier(notifier);
  }

  getRemoteOfflineNotifier(): RemoteOfflineNotifier | undefined {
    return this.localManager?.getRemoteOfflineNotifier();
  }

  /** A Station stops its own idle Instances; only local MCA processes are cleaned here. */
  async cleanupInactive(): Promise<string[]> {
    return this.localManager ? this.localManager.cleanupInactive() : [];
  }

  /** A Station runs its own Instances; only local MCA containers are recycled here. */
  async recycleMcaContainers(appIds: string[]): Promise<string[]> {
    return this.localManager ? this.localManager.recycleMcaContainers(appIds) : [];
  }

  // ---------------------------------------------------------------------------
  // Status
  // ---------------------------------------------------------------------------

  getStatus(): Array<{
    appId: string;
    mcaId: string;
    status: string;
    toolCount: number;
    lastUsed: Date;
    restartCount: number;
    health?: HealthCheckResult;
  }> {
    const remote = this.adapter.getAllSessions().map((s) => ({
      appId: s.appId,
      mcaId: s.appId, // In Agent Apps, appId is the primary identifier
      status: s.status,
      toolCount: s.tools.length,
      lastUsed: s.lastUsedAt,
      restartCount: 0,
      health: { status: s.status === 'active' ? 'ready' as const : 'not_ready' as const, checkedAt: new Date() },
    }));
    const local = this.localManager?.getStatus() ?? [];
    return [...remote, ...local];
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  async kill(appId: string): Promise<void> {
    if (this.adapter.hasSession(appId)) {
      await this.adapter.closeSession(appId);
    } else if (this.localManager) {
      await this.localManager.kill(appId);
    }
  }

  async shutdown(): Promise<void> {
    await this.adapter.shutdown();
    if (this.localManager) {
      await this.localManager.shutdown();
    }
  }

  // ---------------------------------------------------------------------------
  // Scaling — exposed for admin endpoints
  // ---------------------------------------------------------------------------

  addStation(endpoint: StationEndpoint): void {
    this.adapter.addStation(endpoint);
  }

  async removeStation(stationId: string): Promise<void> {
    await this.adapter.removeStation(stationId);
  }

  getStationStatuses() {
    return this.adapter.getStationStatuses();
  }

  async discoverApps() {
    return this.adapter.discoverApps();
  }

  /**
   * Handle a push announcement from a station.
   * Returns discovered apps for the route handler to persist.
   */
  handleAnnounce(payload: AnnouncePayload): AnnounceResult & { discovered: DiscoveredApp[] } {
    return this.adapter.handleAnnounce(payload);
  }

  // ---------------------------------------------------------------------------
  // Callback handling (station → host requests)
  // ---------------------------------------------------------------------------

  /**
   Handle a callback request from a remote station. When a station's app
   calls ctx.storage.put(), ctx.files.object.put(), etc., the station sends
   a callback request to the host. This method dispatches it to the
   appropriate handler and returns the response.
   */
  async handleCallback(request: CallbackRequest): Promise<CallbackResponse> {
    return this.callbackHandlers.handle(request);
  }

  /**
   * Get the callback handlers instance (for use by route handlers).
   */
  getCallbackHandlers(): CallbackHandlers {
    return this.callbackHandlers;
  }

  // ---------------------------------------------------------------------------
  // Lifecycle management
  // ---------------------------------------------------------------------------

  /**
   * Trigger a lifecycle install event for an app installation.
   * Records the installation in MongoDB and returns success.
   */
  async triggerInstall(
    installationId: string,
    workspaceId?: string,
    userId?: string,
  ): Promise<LifecycleInstallResponse> {
    const request: LifecycleInstallRequest = {
      type: 'lifecycle_install',
      installationId,
      workspaceId,
      userId,
    };
    const response = await this.callbackHandlers.handle(request);
    return response as LifecycleInstallResponse;
  }

  /**
   * Trigger a lifecycle uninstall event for an app installation.
   * Marks the installation as uninstalled and cleans up object storage.
   */
  async triggerUninstall(
    installationId: string,
    workspaceId?: string,
  ): Promise<LifecycleUninstallResponse> {
    const request: LifecycleUninstallRequest = {
      type: 'lifecycle_uninstall',
      installationId,
      workspaceId,
    };
    const response = await this.callbackHandlers.handle(request);
    return response as LifecycleUninstallResponse;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  /**
   * The routing facts of an app (its workspace and mcaId) for a tool call.
   * The workspace is remembered per appId, so a tool call reads no app
   * document when the bridge already saw the app (AAHOST-NFR-2).
   */
  private async appForRouting(appId: string): Promise<AppRouting | null> {
    const known = this.appRouting.get(appId);
    if (known) return known;
    const app = await this.mcaService.getApp(appId);
    return app
      ? { appId, mcaId: app.mcaId, name: app.name, ownerId: app.ownerId, ...(app.movedFrom ? { movedFrom: app.movedFrom } : {}) }
      : null;
  }

  /** Index the Station's cached tools of an app and return the entry for `toolName`. */
  private async indexStationTool(
    app: AppRouting,
    toolName: string,
  ): Promise<{ appId: string; mcaId: string; originalName: string } | undefined> {
    const own = await this.ownAppInstallTools(app).catch(() => undefined);
    if (own) this.convertAndIndex(own.tools, app.name, app.appId, own.reportedId);
    else this.convertAndIndex(this.servedTools(app.mcaId), app.name, app.appId, app.mcaId);
    return this.toolIndex.get(toolName);
  }

  /**
   * The tools of one installation of an app with tools of its own
   * (`app.teros.core`, AASTN-REQ-18): the installation a move made lists
   * exactly the MCA's `tools.json`, under the MCA's id; one installed for the
   * app itself lists the app's own tools only, as before the move existed.
   * Undefined for any other app: its Station tools as they are.
   *
   * @spec AASTN-REQ-18
   */
  private async ownAppInstallTools(app: {
    appId: string;
    mcaId: string;
    movedFrom?: string;
  }): Promise<{ reportedId: string; tools: StaticToolDefinition[] } | undefined> {
    const move = mcaMoveByAppId(app.mcaId);
    const own = move?.ownTools;
    if (!move || !own) return undefined;
    if (app.movedFrom === move.mcaId) {
      const tools = (this.localManager?.getStaticToolsForMca(move.mcaId) ?? []).filter((t) => !t.name.startsWith('_'));
      return { reportedId: move.mcaId, tools };
    }
    if (this.servedTools(app.mcaId).length === 0) {
      this.setStaticToolsFromRaw(app.mcaId, await this.adapter.listTools(app.appId));
    }
    return { reportedId: app.mcaId, tools: this.servedTools(app.mcaId).filter((t) => own.includes(t.name)) };
  }

  private convertAndIndex(
    staticTools: StaticToolDefinition[],
    appName: string,
    appId: string,
    mcaId: string,
    forUi = false,
  ): { tools: ToolDefinition[]; mapping: Map<string, string> } {
    const tools: ToolDefinition[] = [];
    const mapping = new Map<string, string>();

    for (const tool of staticTools) {
      if (tool.name.startsWith('_')) continue;

      const kebab = normalizeToolName(tool.name);
      const sanitized = `${appName}_${kebab}`;
      this.toolIndex.set(sanitized, { appId, mcaId: reportedMcaId(mcaId), originalName: tool.name });
      if (!forUi && !isForAgents(tool)) continue;
      mapping.set(sanitized, tool.name);

      tools.push({
        name: sanitized,
        description: tool.description,
        input_schema: {
          type: 'object' as const,
          properties: tool.inputSchema.properties || {},
          required: tool.inputSchema.required,
        },
        ...(tool.annotations ? { annotations: tool.annotations as any } : {}),
        ...(forUi && tool.ui?.visibility ? { visibility: tool.ui.visibility } : {}),
      });
    }

    return { tools, mapping };
  }

  private convertRawAndIndex(
    rawTools: RawToolDefinition[],
    appName: string,
    appId: string,
    mcaId: string,
    forUi = false,
  ): { tools: ToolDefinition[]; mapping: Map<string, string> } {
    const tools: ToolDefinition[] = [];
    const mapping = new Map<string, string>();

    for (const raw of rawTools) {
      if (raw.name.startsWith('_')) continue;

      const kebab = normalizeToolName(raw.name);
      const sanitized = `${appName}_${kebab}`;
      this.toolIndex.set(sanitized, { appId, mcaId: reportedMcaId(mcaId), originalName: raw.name });
      if (!forUi && !isForAgents(raw)) continue;
      mapping.set(sanitized, raw.name);

      tools.push({
        name: sanitized,
        description: raw.description,
        input_schema: {
          type: 'object' as const,
          properties: (raw.parameters as any)?.properties ?? {},
          required: (raw.parameters as any)?.required,
        },
        ...(raw.annotations ? { annotations: raw.annotations as any } : {}),
        ...(forUi && raw.ui?.visibility ? { visibility: raw.ui.visibility } : {}),
      });
    }

    return { tools, mapping };
  }

  private setStaticToolsFromRaw(mcaId: string, rawTools: RawToolDefinition[]): void {
    const staticTools: StaticToolDefinition[] = rawTools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: {
        type: 'object' as const,
        properties: (t.parameters as any)?.properties ?? {},
        required: (t.parameters as any)?.required,
      },
      ...(t.annotations ? { annotations: t.annotations as any } : {}),
      ...(t.ui ? { ui: t.ui } : {}),
    }));
    this.staticToolsCache.set(mcaId, staticTools);
  }

  private buildManagedMca(
    appId: string,
    mcaId: string,
    appName: string,
    tools: ToolDefinition[],
    toolNameMapping: Map<string, string>,
    status: 'ready' | 'standby',
  ): ManagedMca {
    return {
      appId,
      mcaId,
      appName,
      client: null,
      transport: null,
      tools,
      toolNameMapping,
      status,
      lastUsed: new Date(),
      restartCount: 0,
    };
  }
}
