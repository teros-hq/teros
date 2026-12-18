/**
 * Agent Apps Adapter — Session Pool
 *
 * Manages the lifecycle of Agent App sessions across stations.
 * Sessions are opened on-demand and closed after idle timeout.
 *
 * Responsibilities:
 * - Open sessions on the best available station
 * - Cache tool definitions per session
 * - Close idle sessions periodically
 * - Re-route to a different station on failure
 *
 * ZERO external dependencies.
 */

import type {
  HostCapabilities,
  RawToolDefinition,
  SessionInfo,
  ToolCallContext,
  ToolCallResult,
  InstanceHealth,
  Logger,
  AdapterEventHandler,
} from './types';
import { consoleLogger } from './types';
import type { StationRegistry } from './station-registry';
import * as protocol from './protocol-client';
import { terosHostKey } from './host-key';

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface SessionPoolConfig {
  registry: StationRegistry;
  /** Host identity and Host Capabilities, declared again as a delegating Host (AASTN-REQ-5). */
  host: { name: string; version: string };
  capabilities: HostCapabilities;
  timeouts?: {
    sessionOpenMs?: number;
    toolCallMs?: number;
    listToolsMs?: number;
    healthCheckMs?: number;
  };
  idleTimeoutMs?: number;
  cleanupIntervalMs?: number;
  logger?: Logger;
  onEvent?: AdapterEventHandler;
}

// ---------------------------------------------------------------------------
// Internal session state
// ---------------------------------------------------------------------------

interface PooledSession {
  sessionId: string;
  appId: string;
  workspaceId?: string;
  /** The agent the Session runs as (its delegated Principal), when one called. */
  agentId?: string;
  stationId: string;
  stationUrl: string;
  stationToken?: string;
  tools: RawToolDefinition[];
  status: 'active' | 'idle' | 'error' | 'closed';
  lastUsedAt: Date;
  createdAt: Date;
  lastError?: string;
  health?: InstanceHealth;
}

// ---------------------------------------------------------------------------
// Session Pool
// ---------------------------------------------------------------------------

export class SessionPool {
  private sessions = new Map<string, PooledSession>();
  /** Coalesces concurrent opens for the same appId (or appId::workspaceId) */
  private inflightOpens = new Map<string, Promise<PooledSession>>();
  private registry: StationRegistry;
  private host: { name: string; version: string };
  private capabilities: HostCapabilities;
  private log: Logger;
  private onEvent?: AdapterEventHandler;

  private sessionOpenMs: number;
  private toolCallMs: number;
  private listToolsMs: number;
  private healthCheckMs: number;
  private idleTimeoutMs: number;
  private cleanupTimer?: ReturnType<typeof setInterval>;

  constructor(config: SessionPoolConfig) {
    this.registry = config.registry;
    this.host = config.host;
    this.capabilities = config.capabilities;
    this.log = config.logger ?? consoleLogger;
    this.onEvent = config.onEvent;

    this.sessionOpenMs = config.timeouts?.sessionOpenMs ?? 30_000;
    this.toolCallMs = config.timeouts?.toolCallMs ?? 60_000;
    this.listToolsMs = config.timeouts?.listToolsMs ?? 10_000;
    this.healthCheckMs = config.timeouts?.healthCheckMs ?? 10_000;
    this.idleTimeoutMs = config.idleTimeoutMs ?? 30 * 60 * 1000;

    const cleanupMs = config.cleanupIntervalMs ?? 5 * 60 * 1000;
    if (cleanupMs > 0) {
      this.cleanupTimer = setInterval(() => this.cleanupIdle(), cleanupMs);
      if (this.cleanupTimer.unref) this.cleanupTimer.unref();
    }
  }

  // ---------------------------------------------------------------------------
  // Session key helpers
  // ---------------------------------------------------------------------------

  /**
   * Build the session key. Workspace-scoped sessions use `appId::workspaceId`,
   * an agent's own Session (its delegated Principal, AASTN-REQ-5)
   * `appId::workspaceId::agentId`, and a person's own `…::user:<userId>`: what
   * the app asks of another app in a Session is asked as whoever opened it.
   * No fallback scanning — callers must always provide what they used when
   * opening the session.
   *
   * @spec AAWORK-REQ-4
   */
  private sessionKey(appId: string, workspaceId?: string, agentId?: string, userId?: string): string {
    const scoped = workspaceId ? `${appId}::${workspaceId}` : appId;
    if (agentId) return `${scoped}::${agentId}`;
    return userId ? `${scoped}::user:${userId}` : scoped;
  }

  // ---------------------------------------------------------------------------
  // Open / Get
  // ---------------------------------------------------------------------------

  /**
   * Get an active session for an appId (scoped to workspaceId if provided),
   * or open one.
   */
  async getOrOpen(
    appId: string,
    tenant?: { userId?: string; workspaceId?: string; agentId?: string },
  ): Promise<SessionInfo> {
    const key = this.sessionKey(appId, tenant?.workspaceId, tenant?.agentId, tenant?.userId);

    // Return existing active session
    const existing = this.sessions.get(key);
    if (existing && existing.status === 'active') {
      existing.lastUsedAt = new Date();
      return this.toInfo(existing);
    }

    // Coalesce concurrent opens
    const inflight = this.inflightOpens.get(key);
    if (inflight) {
      const session = await inflight;
      return this.toInfo(session);
    }

    const openPromise = this.doOpen(appId, tenant);
    this.inflightOpens.set(key, openPromise);

    try {
      const session = await openPromise;
      return this.toInfo(session);
    } finally {
      this.inflightOpens.delete(key);
    }
  }

  private async doOpen(
    appId: string,
    tenant?: { userId?: string; workspaceId?: string; agentId?: string },
  ): Promise<PooledSession> {
    const key = this.sessionKey(appId, tenant?.workspaceId, tenant?.agentId, tenant?.userId);

    // Find a station (workspace-aware routing)
    const route = this.registry.resolve(appId, tenant?.workspaceId);
    if (!route) {
      throw new Error(`No healthy station available for app '${appId}'`);
    }

    // Ensure handshake
    await this.registry.initialize(route.stationId);

    // An agent's call runs as that agent: Teros connects as the delegating
    // Host of the app's workspace and names the agent (AASTN-REQ-5).
    const token = tenant?.agentId
      ? await this.delegatingKey(route, appId, tenant.workspaceId)
      : route.token;

    // Open session
    const response = await protocol.sessionOpen(
      route.url,
      appId,
      // Several people talk to one agent, so its Session is nobody's (AAWORK-REQ-4).
      { userId: (tenant?.agentId ? undefined : tenant?.userId) ?? 'system', workspaceId: tenant?.workspaceId },
      token,
      { timeoutMs: this.sessionOpenMs },
      this.log,
      tenant?.agentId ? { id: tenant.agentId } : undefined,
    );

    if (response.type === 'error') {
      throw new Error(
        `Failed to open session: ${(response as any).error?.message ?? JSON.stringify(response)}`,
      );
    }

    const sessionId = (response as any).sessionId as string;

    // Fetch tools
    const tools = await this.fetchTools(route.url, token, sessionId);

    const session: PooledSession = {
      sessionId,
      appId,
      workspaceId: tenant?.workspaceId,
      agentId: tenant?.agentId,
      stationId: route.stationId,
      stationUrl: route.url,
      stationToken: token,
      tools,
      status: 'active',
      lastUsedAt: new Date(),
      createdAt: new Date(),
    };

    this.sessions.set(key, session);
    this.registry.incrementSessions(route.stationId);

    this.log.info('Session opened', {
      sessionId,
      appId,
      stationId: route.stationId,
      toolCount: tools.length,
    });

    this.onEvent?.({
      type: 'session:opened',
      sessionId,
      appId,
      stationId: route.stationId,
    });

    return session;
  }

  /**
   * The key Teros calls the Station with as the delegating Host of a
   * workspace, after declaring with it that Teros answers Approvals itself.
   * The declaration is sent before every Session opened as an agent, so a
   * restarted Station knows it again.
   *
   * @spec AASTN-REQ-5
   */
  private async delegatingKey(
    route: { url: string; token?: string },
    appId: string,
    workspaceId: string | undefined,
  ): Promise<string> {
    if (!route.token || !workspaceId) {
      throw new Error(
        `Cannot open a Session as an agent for app '${appId}': the Station token and the app's workspace are required`,
      );
    }
    const key = terosHostKey(route.token, workspaceId);
    const initialized = await protocol.initialize(
      route.url,
      this.host,
      { ...this.capabilities, approvals: true },
      key,
      { timeoutMs: this.sessionOpenMs },
      this.log,
    );
    if (initialized.type === 'error') {
      throw new Error(
        `Station refused Teros as a delegating Host: ${(initialized as any).error?.message ?? JSON.stringify(initialized)}`,
      );
    }
    return key;
  }

  /**
   * Where and with which key Teros reaches the Station of an app as the
   * delegating Host of a workspace, for its Approvals and Policies.
   *
   * @spec AASTN-REQ-6
   * @spec AASTN-REQ-7
   */
  delegatingStation(appId: string, workspaceId: string): { url: string; key: string } {
    const route = this.registry.resolve(appId, workspaceId);
    if (!route?.token) {
      throw new Error(`No Station with a token serves app '${appId}'`);
    }
    return { url: route.url, key: terosHostKey(route.token, workspaceId) };
  }

  private async fetchTools(
    stationUrl: string,
    token: string | undefined,
    sessionId: string,
  ): Promise<RawToolDefinition[]> {
    try {
      const response = await protocol.listTools(
        stationUrl,
        sessionId,
        token,
        { timeoutMs: this.listToolsMs },
        this.log,
      );

      if (response.type === 'error') {
        this.log.warn('list_tools failed', { sessionId, error: response });
        return [];
      }

      return ((response as any).tools ?? []) as RawToolDefinition[];
    } catch (error: any) {
      this.log.warn('Failed to fetch tools', { sessionId, error: error.message });
      return [];
    }
  }

  // ---------------------------------------------------------------------------
  // Tool execution
  // ---------------------------------------------------------------------------

  /**
   * Execute a tool on an active session.
   * Opens the session if needed, and again once if the Station lost it.
   *
   * @spec AASTN-REQ-14
   */
  async callTool(
    appId: string,
    toolName: string,
    args: Record<string, unknown>,
    context: ToolCallContext,
    signal?: AbortSignal,
  ): Promise<ToolCallResult> {
    const result = await this.callToolOnce(appId, toolName, args, context, signal);
    if (result.error?.code !== 'SESSION_NOT_FOUND' || signal?.aborted) return result;
    // The Station no longer knows the Session (it restarted): forget it and
    // the handshake, open a new one and call once more. The call did not run.
    const key = this.sessionKey(appId, context.workspaceId, context.agentId, context.userId);
    const lost = this.sessions.get(key);
    if (lost) {
      this.registry.forgetHandshake(lost.stationId);
      this.forget(key, 'station_lost_session');
    }
    this.log.warn('Station lost the session; reopening', { appId, toolName });
    return this.callToolOnce(appId, toolName, args, context, signal);
  }

  private async callToolOnce(
    appId: string,
    toolName: string,
    args: Record<string, unknown>,
    context: ToolCallContext,
    signal?: AbortSignal,
  ): Promise<ToolCallResult> {
    const session = await this.ensureActive(appId, context);
    const startTime = Date.now();

    try {
      session.lastUsedAt = new Date();

      const response = await protocol.callTool(
        session.stationUrl,
        session.sessionId,
        toolName,
        args,
        {
          userId: context.userId ?? 'system',
          workspaceId: context.workspaceId,
          installationId: context.installationId,
          channelId: context.channelId,
          agentId: context.agentId,
          requestId: context.requestId,
          userDisplayName: context.userDisplayName,
          userAvatarUrl: context.userAvatarUrl,
          ...(context.origin ? { origin: context.origin } : {}),
        },
        session.stationToken,
        { timeoutMs: this.toolCallMs, signal },
        this.log,
        context.approvalId,
      );

      const durationMs = Date.now() - startTime;

      if (response.type === 'error') {
        const errorMsg = (response as any).error?.message ?? 'Unknown error';
        const errorCode = (response as any).error?.code ?? 'UNKNOWN';

        this.onEvent?.({
          type: 'tool:executed',
          sessionId: session.sessionId,
          toolName,
          durationMs,
          success: false,
        });

        // AASTN-REQ-7: the person must approve this call; it did not run.
        const details = (response as any).error?.details;
        const approvalRequired =
          errorCode === 'APPROVAL_REQUIRED' && typeof details?.approvalId === 'string'
            ? { approvalId: details.approvalId as string, expiresAt: String(details.expiresAt) }
            : undefined;

        return {
          success: false,
          output: `[${errorCode}] ${errorMsg}`,
          duration: durationMs,
          error: { code: errorCode, message: errorMsg },
          ...(approvalRequired ? { approvalRequired } : {}),
        };
      }

      const result = this.parseToolResult(response, durationMs);

      this.onEvent?.({
        type: 'tool:executed',
        sessionId: session.sessionId,
        toolName,
        durationMs,
        success: result.success,
      });

      return result;
    } catch (error: any) {
      const durationMs = Date.now() - startTime;

      // Mark session as error for potential re-open
      session.status = 'error';
      session.lastError = error.message;

      this.onEvent?.({
        type: 'session:error',
        sessionId: session.sessionId,
        appId,
        error: error.message,
      });

      return {
        success: false,
        output: `Error: ${error.message}`,
        duration: durationMs,
        error: { code: error.code ?? 'INTERNAL_ERROR', message: error.message },
      };
    }
  }

  private parseToolResult(
    response: Record<string, unknown>,
    durationMs: number,
  ): ToolCallResult {
    const success = (response as any).success !== false;
    let output = '';
    const attachments: Array<{ url: string; mime: string; filename?: string }> = [];

    // Result (string or JSON)
    if ((response as any).result !== undefined) {
      output =
        typeof (response as any).result === 'string'
          ? (response as any).result
          : JSON.stringify((response as any).result);
    }

    // A typed result beside the text (agentapps IFACE-REQ-10): kept as is for a UI.
    const typed = (response as any).structuredContent;
    const structuredContent =
      typed !== undefined && !Array.isArray(typed) ? (typed as unknown) : undefined;

    // Structured content (text/image/resource items)
    if (Array.isArray((response as any).structuredContent)) {
      for (const item of (response as any).structuredContent) {
        if (item.type === 'text' && item.text) {
          output += item.text;
        } else if (item.type === 'image' && item.data && item.mimeType) {
          attachments.push({
            url: `data:${item.mimeType};base64,${item.data}`,
            mime: item.mimeType,
          });
        } else if (item.type === 'resource' && item.resource?.uri) {
          attachments.push({
            url: item.resource.uri,
            mime: item.resource.mimeType ?? 'application/octet-stream',
            filename: item.resource.text,
          });
        }
      }
    }

    // Attachments
    if (Array.isArray((response as any).attachments)) {
      for (const att of (response as any).attachments) {
        attachments.push({ url: att.url, mime: att.mime, filename: att.filename });
      }
    }

    // Error fallback
    if (!output && (response as any).error) {
      output = (response as any).error.message ?? JSON.stringify((response as any).error);
    }

    return {
      success,
      output,
      attachments: attachments.length > 0 ? attachments : undefined,
      duration: (response as any).duration ?? durationMs,
      ...(structuredContent !== undefined ? { structuredContent } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Health
  // ---------------------------------------------------------------------------

  async checkHealth(appId: string, workspaceId?: string): Promise<InstanceHealth> {
    const key = this.sessionKey(appId, workspaceId);
    const session = this.sessions.get(key);
    if (!session || session.status !== 'active') {
      return { status: 'not_ready', message: 'No active session', checkedAt: new Date() };
    }

    try {
      const response = await protocol.healthCheck(
        session.stationUrl,
        session.sessionId,
        session.stationToken,
        { timeoutMs: this.healthCheckMs },
        this.log,
      );

      const health: InstanceHealth = {
        status: (response as any).status ?? 'ready',
        message: (response as any).message,
        issues: (response as any).issues,
        version: (response as any).version,
        uptime: (response as any).uptime,
        checkedAt: new Date(),
      };

      session.health = health;
      return health;
    } catch (error: any) {
      const health: InstanceHealth = {
        status: 'not_ready',
        message: error.message,
        checkedAt: new Date(),
      };
      session.health = health;
      return health;
    }
  }

  // ---------------------------------------------------------------------------
  // Query
  // ---------------------------------------------------------------------------

  hasSession(appId: string, workspaceId?: string): boolean {
    const key = this.sessionKey(appId, workspaceId);
    const s = this.sessions.get(key);
    return !!s && s.status === 'active';
  }

  getSession(appId: string, workspaceId?: string): SessionInfo | null {
    const key = this.sessionKey(appId, workspaceId);
    const s = this.sessions.get(key);
    return s ? this.toInfo(s) : null;
  }

  getTools(appId: string, workspaceId?: string): RawToolDefinition[] {
    const key = this.sessionKey(appId, workspaceId);
    return this.sessions.get(key)?.tools ?? [];
  }

  getAllSessions(): SessionInfo[] {
    return Array.from(this.sessions.values()).map((s) => this.toInfo(s));
  }

  // ---------------------------------------------------------------------------
  // Close
  // ---------------------------------------------------------------------------

  async close(appId: string, reason = 'explicit', workspaceId?: string): Promise<void> {
    const key = this.sessionKey(appId, workspaceId);
    await this.closeByKey(key, reason);
  }

  /**
   * Close a session by its exact pool key (appId or appId::workspaceId).
   */
  private async closeByKey(key: string, reason: string): Promise<void> {
    const session = this.sessions.get(key);
    if (!session) return;

    try {
      if (session.sessionId && session.status !== 'closed') {
        await protocol.sessionClose(
          session.stationUrl,
          session.sessionId,
          reason,
          session.stationToken,
          { timeoutMs: 10_000 },
          this.log,
        ).catch(() => {}); // best-effort
      }
    } finally {
      this.registry.decrementSessions(session.stationId);
      session.status = 'closed';
      this.sessions.delete(key);

      this.log.info('Session closed', { appId: session.appId, sessionId: session.sessionId, reason });
      this.onEvent?.({
        type: 'session:closed',
        sessionId: session.sessionId,
        appId: session.appId,
        reason,
      });
    }
  }

  /** Drop a Session the Station no longer has, without telling the Station. */
  private forget(key: string, reason: string): void {
    const session = this.sessions.get(key);
    if (!session) return;
    this.registry.decrementSessions(session.stationId);
    session.status = 'closed';
    this.sessions.delete(key);
    this.onEvent?.({
      type: 'session:closed',
      sessionId: session.sessionId,
      appId: session.appId,
      reason,
    });
  }

  /** Close every Session on a Station, whoever opened it. */
  async closeStation(stationId: string, reason: string): Promise<void> {
    const keys = [...this.sessions].filter(([, s]) => s.stationId === stationId).map(([key]) => key);
    await Promise.allSettled(keys.map((key) => this.closeByKey(key, reason)));
  }

  async closeAll(reason = 'shutdown'): Promise<void> {
    const keys = Array.from(this.sessions.keys());
    await Promise.allSettled(keys.map((key) => this.closeByKey(key, reason)));
  }

  // ---------------------------------------------------------------------------
  // Cleanup
  // ---------------------------------------------------------------------------

  private async cleanupIdle(): Promise<void> {
    const now = Date.now();
    const toClose: string[] = [];

    for (const [key, session] of this.sessions) {
      const idleMs = now - session.lastUsedAt.getTime();
      if (idleMs > this.idleTimeoutMs && session.status === 'active') {
        toClose.push(key);
      }
    }

    for (const key of toClose) {
      const session = this.sessions.get(key);
      this.log.info('Closing idle session', { appId: session?.appId, key });
      await this.closeByKey(key, 'idle_timeout');
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async ensureActive(
    appId: string,
    context: ToolCallContext,
  ): Promise<PooledSession> {
    const key = this.sessionKey(appId, context.workspaceId, context.agentId, context.userId);
    const existing = this.sessions.get(key);

    if (existing && existing.status === 'active') {
      return existing;
    }

    // Session doesn't exist or is in error — (re)open
    if (existing) {
      // Close the broken session first
      await this.closeByKey(key, 'reopen');
    }

    await this.getOrOpen(appId, {
      userId: context.userId,
      workspaceId: context.workspaceId,
      agentId: context.agentId,
    });

    const session = this.sessions.get(key);
    if (!session || session.status !== 'active') {
      throw new Error(`Failed to establish session for app '${appId}'`);
    }

    return session;
  }

  private toInfo(s: PooledSession): SessionInfo {
    return {
      sessionId: s.sessionId,
      appId: s.appId,
      workspaceId: s.workspaceId,
      stationId: s.stationId,
      stationUrl: s.stationUrl,
      tools: s.tools,
      status: s.status,
      lastUsedAt: s.lastUsedAt,
      createdAt: s.createdAt,
      lastError: s.lastError,
    };
  }

  shutdown(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }
}
