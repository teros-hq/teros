/**
 * Agent Apps Adapter — Manager (Facade)
 *
 * High-level API for consuming Agent Apps from any host platform.
 * Coordinates the StationRegistry, SessionPool, and CatalogSync.
 *
 * This is the ONLY class external code needs to import.
 *
 * ZERO external dependencies — no database, no Teros, no framework imports.
 */

import type {
  AgentAppsConfig,
  StationEndpoint,
  StationStatus,
  RawToolDefinition,
  SessionInfo,
  ToolCallContext,
  ToolCallResult,
  InstanceHealth,
  DiscoveredApp,
  AnnouncePayload,
  AnnounceResult,
  AdapterEvent,
  AdapterEventHandler,
  AppUiBundle,
  Logger,
} from './types';
import { consoleLogger } from './types';
import { StationRegistry } from './station-registry';
import { SessionPool } from './session-pool';
import { discoverAll, type SyncResult } from './catalog-sync';
import { manifestIconPath, safeSvgIcon } from './app-icon';
import * as protocol from './protocol-client';
import type { StationPolicy, StationRule } from './protocol-client';
import { agentPrincipalId } from './host-key';

export class AgentAppsManager {
  private registry: StationRegistry;
  private pool: SessionPool;
  private log: Logger;
  private eventHandlers: AdapterEventHandler[] = [];

  constructor(config: AgentAppsConfig) {
    this.log = config.logger ?? consoleLogger;

    const onEvent = (event: AdapterEvent) => {
      for (const handler of this.eventHandlers) {
        try {
          handler(event);
        } catch {
          // swallow listener errors
        }
      }
    };

    this.registry = new StationRegistry({
      stations: config.stations,
      globalToken: config.globalToken,
      host: config.host,
      capabilities: config.capabilities,
      initializeTimeoutMs: config.timeouts?.initializeMs,
      pingIntervalMs: config.health?.pingIntervalMs,
      failureThreshold: config.health?.failureThreshold,
      recoveryThreshold: config.health?.recoveryThreshold,
      logger: this.log,
      onEvent,
    });

    this.pool = new SessionPool({
      registry: this.registry,
      host: config.host,
      capabilities: config.capabilities,
      timeouts: {
        sessionOpenMs: config.timeouts?.sessionOpenMs,
        toolCallMs: config.timeouts?.toolCallMs,
        listToolsMs: config.timeouts?.listToolsMs,
        healthCheckMs: config.timeouts?.healthCheckMs,
      },
      idleTimeoutMs: config.sessions?.idleTimeoutMs,
      cleanupIntervalMs: config.sessions?.cleanupIntervalMs,
      logger: this.log,
      onEvent,
    });

    this.log.info('AgentAppsManager created', {
      stations: config.stations.map((c) => ({
        id: c.id,
        url: c.url,
        region: c.region,
      })),
    });
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Initialize all stations (handshake). Call on startup.
   * Best-effort — returns which succeeded and which failed.
   */
  async initialize(): Promise<{ ok: string[]; failed: string[] }> {
    return this.registry.initializeAll();
  }

  /**
   * Graceful shutdown: close all sessions, stop health pings.
   */
  async shutdown(): Promise<void> {
    this.log.info('Shutting down AgentAppsManager');
    await this.pool.closeAll('shutdown');
    this.pool.shutdown();
    this.registry.shutdown();
  }

  // ---------------------------------------------------------------------------
  // Tool operations
  // ---------------------------------------------------------------------------

  /**
   * List tools available on an app.
   * Opens a session if needed.
   */
  async listTools(appId: string): Promise<RawToolDefinition[]> {
    const session = await this.pool.getOrOpen(appId);
    return session.tools;
  }

  /**
   * Execute a tool. Opens a session if needed.
   */
  async callTool(
    appId: string,
    toolName: string,
    args: Record<string, unknown>,
    context: ToolCallContext,
    signal?: AbortSignal,
  ): Promise<ToolCallResult> {
    return this.pool.callTool(appId, toolName, args, context, signal);
  }

  // ---------------------------------------------------------------------------
  // UI (agentapps IFACE)
  // ---------------------------------------------------------------------------

  /**
   * The `ui` section of the manifest of `stationAppId`, from the Station that
   * serves the installation; `null` when the App declares none.
   *
   * @spec AAUI-REQ-1
   * @spec AAUI-REQ-2
   */
  async fetchUiManifest(
    installationId: string,
    stationAppId: string,
    workspaceId?: string,
  ): Promise<Record<string, unknown> | null> {
    const manifest = await this.fetchManifest(installationId, stationAppId, workspaceId);
    const ui = manifest?.ui;
    return ui && typeof ui === 'object' ? (ui as Record<string, unknown>) : null;
  }

  /**
   * The id of the Station that serves the installation, asked to that Station.
   *
   * @spec AASTN-REQ-15
   */
  async stationIdOf(installationId: string, workspaceId?: string): Promise<string> {
    const route = this.registry.resolve(installationId, workspaceId);
    if (!route) throw new Error(`No Station serves app '${installationId}'`);
    return protocol.getStationId(route.url, route.token);
  }

  /** The App's whole manifest, from the Station that serves the installation. */
  async fetchManifest(
    installationId: string,
    stationAppId: string,
    workspaceId?: string,
  ): Promise<Record<string, unknown> | null> {
    const route = this.registry.resolve(installationId, workspaceId);
    if (!route) return null;
    const text = await protocol.getStationAppFile(route.url, stationAppId, 'manifest', route.token, {
      timeoutMs: 10_000,
    });
    if (!text) return null;
    const body = JSON.parse(text) as { manifest?: Record<string, unknown> } & Record<string, unknown>;
    return body.manifest ?? body;
  }

  async fetchStationManifest(stationId: string, stationAppId: string): Promise<Record<string, unknown> | null> {
    const station = this.registry.get(stationId);
    if (!station) return null;
    const text = await protocol.getStationAppFile(station.url, stationAppId, 'manifest', station.token, {
      timeoutMs: 10_000,
    });
    if (!text) return null;
    const body = JSON.parse(text) as { manifest?: Record<string, unknown> } & Record<string, unknown>;
    return body.manifest ?? body;
  }

  /**
   * The App's UI: its manifest `ui` section, `ui/integrity.json` and the web
   * entry, as the Station serves them, and its icon. Teros checks them before
   * mounting (AAUI-REQ-4), not here.
   *
   * @spec AAUI-REQ-1
   * @spec AAUI-REQ-8
   */
  async fetchUi(
    installationId: string,
    stationAppId: string,
    workspaceId?: string,
  ): Promise<AppUiBundle | null> {
    const manifest = await this.fetchManifest(installationId, stationAppId, workspaceId);
    const ui = manifest?.ui && typeof manifest.ui === 'object' ? (manifest.ui as Record<string, unknown>) : null;
    const web = (ui?.artifacts as { web?: { path?: string; entry?: string } } | undefined)?.web;
    if (!manifest || !ui || !web?.path || !web.entry) return null;
    const route = this.registry.resolve(installationId, workspaceId);
    if (!route) return null;
    const entry = `${web.path.replace(/^ui\/?/, '').replace(/\/+$/, '')}/${web.entry}`.replace(/^\//, '');
    const get = (path: string) =>
      protocol.getStationAppFile(route.url, stationAppId, path, route.token, { timeoutMs: 15_000 });
    const iconPath = manifestIconPath(manifest);
    const [integrity, script, iconSvg] = await Promise.all([
      get('ui/integrity.json'),
      get(`ui/${entry}`),
      iconPath ? get(`bundles/${iconPath}`).catch(() => null) : Promise.resolve(null),
    ]);
    if (integrity === null || script === null) return null;
    const icon = iconSvg ? safeSvgIcon(iconSvg) : null;
    return { ui, files: { 'integrity.json': integrity, [entry]: script }, ...(icon ? { icon } : {}) };
  }

  // ---------------------------------------------------------------------------
  // Approvals and Policies of agents (Teros as a delegating Host)
  // ---------------------------------------------------------------------------

  /**
   * Send the person's decision on an Approval the Station raised for a call
   * to `appId` of `workspaceId`. False when the Station no longer has it
   * pending (expired, unknown or already decided).
   *
   * @spec AASTN-REQ-7
   */
  async decideApproval(
    appId: string,
    workspaceId: string,
    approvalId: string,
    decision: 'approve' | 'deny',
  ): Promise<boolean> {
    const station = this.pool.delegatingStation(appId, workspaceId);
    const { decided } = await protocol.decideApproval(station.url, approvalId, decision, station.key);
    return decided;
  }

  /**
   * An agent's Policy in the Station that serves `appId` of `workspaceId`,
   * or null when it has none.
   *
   * @spec AASTN-REQ-6
   */
  async getAgentPolicy(appId: string, workspaceId: string, agentId: string): Promise<StationPolicy | null> {
    const station = this.pool.delegatingStation(appId, workspaceId);
    return protocol.getPolicy(station.url, agentPrincipalId(agentId), station.key);
  }

  /** Write an agent's Policy. @spec AASTN-REQ-6 */
  async putAgentPolicy(
    appId: string,
    workspaceId: string,
    agentId: string,
    policy: { rules: StationRule[]; defaultEffect?: StationPolicy['defaultEffect'] },
  ): Promise<StationPolicy> {
    const station = this.pool.delegatingStation(appId, workspaceId);
    return protocol.putPolicy(station.url, agentPrincipalId(agentId), policy, station.key);
  }

  /** Delete an agent's Policy. @spec AASTN-REQ-6 */
  async deleteAgentPolicy(appId: string, workspaceId: string, agentId: string): Promise<boolean> {
    const station = this.pool.delegatingStation(appId, workspaceId);
    return protocol.deletePolicy(station.url, agentPrincipalId(agentId), station.key);
  }

  // ---------------------------------------------------------------------------
  // Session management
  // ---------------------------------------------------------------------------

  /**
   * Ensure a session exists for an app. Does not execute any tool.
   */
  async warmup(appId: string): Promise<SessionInfo> {
    return this.pool.getOrOpen(appId);
  }

  /**
   * Close a session.
   */
  async closeSession(appId: string, reason = 'explicit', workspaceId?: string): Promise<void> {
    return this.pool.close(appId, reason, workspaceId);
  }

  /**
   * Get session info for an app (null if no session).
   */
  getSession(appId: string, workspaceId?: string): SessionInfo | null {
    return this.pool.getSession(appId, workspaceId);
  }

  /**
   * Get all active sessions.
   */
  getAllSessions(): SessionInfo[] {
    return this.pool.getAllSessions();
  }

  /**
   * Check if a session exists for an app.
   */
  hasSession(appId: string, workspaceId?: string): boolean {
    return this.pool.hasSession(appId, workspaceId);
  }

  // ---------------------------------------------------------------------------
  // Health
  // ---------------------------------------------------------------------------

  /**
   * Health check for a specific app instance.
   */
  async checkInstanceHealth(appId: string, workspaceId?: string): Promise<InstanceHealth> {
    return this.pool.checkHealth(appId, workspaceId);
  }

  /**
   * Get station statuses.
   */
  getStationStatuses(): StationStatus[] {
    return this.registry.getStatuses();
  }

  /**
   * Summary of station health.
   */
  getStationHealthSummary(): {
    total: number;
    healthy: number;
    degraded: number;
    unhealthy: number;
  } {
    return this.registry.getHealthySummary();
  }

  // ---------------------------------------------------------------------------
  // Station management (hot-add/remove for scaling)
  // ---------------------------------------------------------------------------

  /**
   * Add a station at runtime. Useful for auto-scaling.
   */
  addStation(endpoint: StationEndpoint): void {
    this.registry.addStation(endpoint);
  }

  /**
   * Remove a station at runtime.
   * Closes all sessions on that station first.
   */
  async removeStation(stationId: string): Promise<void> {
    // Drain sessions from this station
    await this.pool.closeStation(stationId, 'station_removed');
    this.registry.removeStation(stationId);
  }

  // ---------------------------------------------------------------------------
  // Catalog discovery
  // ---------------------------------------------------------------------------

  /**
   * Discover apps from all stations.
   * Returns raw data — caller decides how to persist.
   */
  async discoverApps(): Promise<SyncResult> {
    return discoverAll({
      registry: this.registry,
      logger: this.log,
      onEvent: (event) => {
        for (const handler of this.eventHandlers) {
          try {
            handler(event);
          } catch {
            // swallow
          }
        }
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Push announcements (station → host)
  // ---------------------------------------------------------------------------

  /**
   * Handle a push announcement from a station.
   *
   * When a station starts up or registers a new app, it POSTs to the
   * host's announce endpoint. This method processes that payload:
   * - Auto-registers unknown stations
   * - Returns DiscoveredApp[] for the caller to persist however it wants
   *
   * The method itself does NOT touch any database — it returns structured
   * data that the host-specific bridge layer persists.
   */
  handleAnnounce(payload: AnnouncePayload): AnnounceResult & { discovered: DiscoveredApp[] } {
    const { stationId, stationUrl, region, apps } = payload;

    // Auto-register unknown stations
    let stationRegistered = false;
    const existing = this.registry.get(stationId);
    if (!existing) {
      this.registry.addStation({
        id: stationId,
        url: stationUrl,
        region,
        appIds: apps.map((a) => a.appId),
      });
      stationRegistered = true;

      this.log.info('Auto-registered station from announce', {
        stationId,
        stationUrl,
        region,
        appCount: apps.length,
      });

      this.emit({ type: 'station:registered', stationId, url: stationUrl });
    }

    const discovered: DiscoveredApp[] = [];
    const rejected: Array<{ appId: string; reason: string }> = [];

    for (const app of apps) {
      if (!app.appId || !app.name || !Array.isArray(app.tools)) {
        rejected.push({ appId: app.appId ?? '(missing)', reason: 'Invalid payload: missing appId, name, or tools' });
        continue;
      }

      discovered.push({
        appId: app.appId,
        name: app.name,
        version: app.version,
        tools: app.tools,
        stationId,
        stationUrl,
      });
    }

    this.log.info('Processed announce', {
      stationId,
      accepted: discovered.length,
      rejected: rejected.length,
    });

    this.emit({
      type: 'catalog:announced',
      stationId,
      apps: discovered.map((a) => a.appId),
    });

    return { accepted: discovered.length, rejected, stationRegistered, discovered };
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  private emit(event: AdapterEvent): void {
    for (const handler of this.eventHandlers) {
      try {
        handler(event);
      } catch {
        // swallow listener errors
      }
    }
  }

  /**
   * Subscribe to adapter events.
   * Returns an unsubscribe function.
   */
  onEvent(handler: AdapterEventHandler): () => void {
    this.eventHandlers.push(handler);
    return () => {
      const idx = this.eventHandlers.indexOf(handler);
      if (idx >= 0) this.eventHandlers.splice(idx, 1);
    };
  }
}
