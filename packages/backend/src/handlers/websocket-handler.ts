/**
 * WebSocket Handler
 * Handles WebSocket connections and message routing
 */

import type { Clock, ILLMClient, SessionStore } from "@teros/core"
import type { AuthMessage, ClientMessage, ServerMessage } from "@teros/shared"
import { isClientMessage, isWsRequest, normalizeError, parseClientMessage, TEROS_EDITION } from "@teros/shared"
import type { Db } from "mongodb"
import type { IncomingMessage } from "http"
import type { RawData, WebSocket, WebSocketServer } from "ws"
import type { AuthManager } from "../auth/auth-manager"
import type { IdentityService } from "../auth/identity-service"
import type { SessionService } from "../auth/session-service"
import type { McaOAuth } from "../auth/mca-oauth"
import { reportError, runWithRequestContext } from "../lib/observability"
import { getWsLogger, jsonBytes } from "../lib/ws-logger"
import { createLogger } from "../lib/logger"
import { upgradeCookieToken } from "../lib/session-cookie"
import { config } from "../config"
import { type SecretsManager, secrets as defaultSecrets } from "../secrets/secrets-manager"
import { bootSetupService } from "../services/setup/boot"
import { bootCommunityTelemetry, getCommunityTelemetry } from "../services/telemetry/boot"
import { register as registerSetupDomain } from "./domains/setup"
import { register as registerUpdatesDomain } from "./domains/updates"
import { bootUpdates, getUpdateService } from "../services/updates/boot"
import { register as registerAdminCommunityDomain } from "./domains/admin-community"
import type { DesktopStateService } from "../services/desktop-state-service"
import type { SkillService } from "../services/skill-service"
import type { ChannelManager } from "../services/channel-manager"
import { FeedbackService } from "../services/feedback-service"
import type { McaManager } from "../services/mca-manager"
import { McaService } from "../services/mca-service"
import { ModelService } from "../services/model-service"
import { ProviderService } from "../services/provider-service"
import type { SessionManager } from "../services/session-manager"
import type { VolumeService } from "../services/volume-service"
import type { WorkspaceService } from "../services/workspace-service"
import { ShareService } from "../services/share-service"
import { UsageService } from "../services/usage-service"
import { loggingMiddleware, WsRouter } from "../ws-framework"

import { UserService } from "../auth/user-service"
import { isDevAutologinRequestAllowed } from "../auth/dev-autologin"
import { AuthHandler } from "./auth-handler"
import { register as registerAdminDomain } from "./domains/admin"
import { register as registerAdminApiDomain } from "./domains/admin-api"
import { register as registerBillingDomain } from "./domains/billing"
import { register as registerAgentDomain } from "./domains/agent"
import { register as registerAppDomain } from "./domains/app"
import { createSubscribeFlowHandler } from "./domains/board/subscribe-flow"
import { createUnsubscribeFlowHandler } from "./domains/board/unsubscribe-flow"
import { createRegisterWebhookHandler, createCancelWebhookHandler, createGetWebhookUrlHandler } from "./domains/board/flow-webhook"
import { createRegisterEventHandler, createCancelEventHandler, createListEventTriggersHandler } from "./domains/board/flow-event"
import { register as registerChannelDomain } from "./domains/channel"
import { LetterService } from "../services/letter-service"
import { InternalLLMService } from "../services/internal-llm-service"
import { register as registerAutomateDomain } from "./domains/automate"
import { register as registerArtifactDomain } from "./domains/artifact"
import type { AutomateRunner } from "../services/automate-runner"
import {
  cleanupWatcherRegistry,
  createWatcherRegistry,
  register as registerFileWatcherDomain,
  type WatcherRegistry,
} from "./domains/file-watcher"
import { register as registerProfileDomain } from "./domains/profile"
import { register as registerProviderDomain } from "./domains/provider"
import { register as registerWorkspaceDomain } from "./domains/workspace"
import { register as registerNavbarDomain } from "./domains/navbar"
import { register as registerAppRequestDomain } from "./domains/app-request"
import { register as registerDecisionDomain } from "./domains/decision"
import type { AppRequestService } from "../services/app-requests/app-request-service"
import type { DecisionService } from "../services/decisions/decision-service"
import { register as registerWaitingDomain } from "./domains/waiting"
import type { WaitingService } from "../services/waiting/waiting-service"
import { register as registerFsBrowserDomain } from "./domains/fs-browser"
import { register as registerFeedbackDomain } from "./domains/feedback"
import { register as registerFileShareDomain } from "./domains/file-share"
import { register as registerShareDomain } from "./domains/share"
import { register as registerSkillDomain } from "./domains/skill"
import { register as registerProjectDomain } from "./domains/project"
import { register as registerDesktopStateDomain } from "./domains/desktop-state"
import { registerUserApiDomain } from "./domains/user-api"
import { register as registerTerminalDomain, type TerminalDomainDeps } from "./domains/terminal"
import { register as registerUiDomain } from "./domains/ui"
import { register as registerFeatureFlagDomain } from "./domains/feature-flag"
import { register as registerSubscriptionsDomain } from "./domains/subscriptions"
import type { AgentWakeUpCallback, EventHandler } from "./event-handler"
import { MessageHandler } from "./message-handler"
import type { PubSubService } from "../services/pubsub-service"
import type { MCAEventSubscriptionService } from "../services/mca-event-subscription-service"
import type { PtyManager } from "../services/pty-manager"
import { UiStateManager } from "../services/ui-state-manager"
import type { TerminalStreamServer } from "../services/terminal/stream-server"
import type { McaStreamRelay } from "../services/mca-stream-relay"
import { register as registerStreamDomain } from "./domains/stream"

const log = createLogger('WebSocketHandler')

export interface WebSocketHandlerOptions {
  authHandler?: AuthHandler
  /** Reloj inyectable — determinista (FixedClock) en modo test. TER-563. */
  clock?: Clock
  mcaManager?: McaManager | null
  llmClient?: ILLMClient
  toolExecutor?: any // Mock tool executor for tests
  flowWebhookService?: import('../services/flow-webhook-service').FlowWebhookService | null
  /** Flow Event Service — for registering/cancelling event triggers on flows (Phase 4) */
  flowEventService?: import('../services/flow-event-service').FlowEventService | null
  secretsManager?: SecretsManager
  mcaOAuth?: McaOAuth | null
  authManager?: AuthManager | null
  workspaceService?: WorkspaceService | null
  /** Navbar pins (NAV spec) — registered only when wired (needs workspaceService). */
  navbarPinsService?: import('../services/navbar-pins-service').NavbarPinsService | null
  volumeService?: VolumeService | null
  automateRunner?: AutomateRunner | null

  eventHandler?: EventHandler | null
  pubSubService?: PubSubService | null
  mcaEventSubscriptionService?: MCAEventSubscriptionService | null
  ptyManager?: PtyManager | null
  /** /ws/terminal data plane (tickets, live viewers). Null when not wired. */
  terminalStream?: TerminalStreamServer | null
  /** MCA streams relay (spec MCS), resolved lazily: it is created after this handler. */
  getStreamRelay?: () => McaStreamRelay | null
  /** F4·C0 — Latitude score emitter for the 👎 feedback hook. Null when not wired. */
  // Injectable services (avoids manual `new` inside constructor)
  userService?: UserService | null
  identityService?: IdentityService | null
  sessionService?: SessionService | null
  providerService?: ProviderService | null
  modelService?: ModelService | null
  mcaService?: McaService | null
  shareService?: ShareService | null
  skillService?: SkillService | null
  desktopStateService?: DesktopStateService | null
  featureFlagService?: import("../services/feature-flag-service").FeatureFlagService | null
  feedbackService?: FeedbackService | null
  stripePaymentService?: import("./domains/admin/billing-admin").BillingAdminDeps["stripePaymentService"]

  // Agent-usage instrumentation services (forwarded to MessageHandler via setters)
  agentUsageSessionService?: import("../services/agent-usage-session-service").AgentUsageSessionService | null
  toolExecutionService?: import("../services/tool-execution-service").ToolExecutionService | null
  agentUsageHealthDeps?: {
    buffer: import("../services/usage-event-buffer").UsageEventBuffer
    reconciler: import("../services/agent-usage-reconciler").AgentUsageReconciler
    rollup: import("../services/agent-usage-rollup-job").AgentUsageRollupJob
  } | null
  /** F4·C1 return path — decorates the Session Trace with a Latitude signal badge. */
  latitudeSignalIndex?: import("../services/latitude-signal-index").LatitudeSignalIndex | null
  /** F4·C2 — reads Latitude's clustered signals for the admin dashboard. */
  latitudeReadClient?: import("../services/latitude-read-client").LatitudeReadClient | null
  /** Voice Mode v2 F4 — lazy resolver for the native voice loop (it is
   * constructed AFTER this handler in server-bootstrap): wires
   * admin-api.voice-telemetry-* (health telemetry query surface, AC-9). */
  getVoiceLoop?: () => import("../handlers/voice-loop").VoiceLoop | null
}

export class WebSocketHandler {
  private authHandler: AuthHandler
  private messageHandler: MessageHandler
  private mcaService: McaService
  private modelService: ModelService
  private providerService: ProviderService
  private mcaOAuth?: McaOAuth | null
  private userAuthManager?: AuthManager | null

  // Stored for lazy FileWatcherRegistry creation per connection
  private volumeService: VolumeService | null = null
  private workspaceService: WorkspaceService | null = null

  // Health deps for agent-usage status surface (optional)
  private agentUsageHealthDeps: WebSocketHandlerOptions['agentUsageHealthDeps'] | null = null

  // Map WebSocket to sessionId for quick lookup
  private wsToSession: WeakMap<WebSocket, string> = new WeakMap()

  // Map WebSocket to client IP (captured at connection time)
  private wsToIp: WeakMap<WebSocket, string> = new WeakMap()

  // Map WebSocket to the raw auth token (needed by impersonation handlers)
  private wsToToken: WeakMap<WebSocket, string> = new WeakMap()

  // Map WebSocket to the User-Agent header captured at handshake
  private wsToUserAgent: WeakMap<WebSocket, string | null> = new WeakMap()
  // Connections allowed to use the local-only dev auto-login (decided at upgrade
  // from the raw socket + headers; see auth/dev-autologin.ts)
  private wsDevAutologin: WeakMap<WebSocket, boolean> = new WeakMap()
  // Session token carried by the httpOnly cookie on the WS upgrade request
  // (F2). Web clients that just reloaded authenticate with method "cookie":
  // the browser sends teros_session on the handshake, we resolve it here and
  // validate it exactly like a token-auth frame. The frame itself carries no
  // token, so a same-origin script can never learn the 30-day token from us.
  private wsToCookieToken: WeakMap<WebSocket, string | null> = new WeakMap()

  /**
   * Handshake diagnostics for unauthenticated sockets: the type of the first
   * frame the client sent (null = it never sent anything at all) and the total
   * frame count so far. This is what separates the two shapes of the auth-timeout
   * loop: a socket whose firstFrame is null is a tab reconnecting without a token
   * (revoked/expired session), while one whose firstFrame is "ping" is a keepalive
   * loop that never attempts auth. Both burn a connection every 30 s. TER-564.
   */
  private wsHandshake: WeakMap<WebSocket, { firstFrame: string | null; frames: number }> = new WeakMap()

  // UserService for access control checks
  private userService: UserService

  // New WsRouter — handles framework-migrated actions
  private wsRouter: WsRouter

  // PubSubService — unified pub/sub (replaces SubscriptionManager for file-watcher)
  private pubSubService: PubSubService | null = null

  // Live mirror of the user's desktop (ui.* domain, spec 20261022_ui-state-mca.md)
  private uiStateManager: UiStateManager | null = null

  // FeedbackService — message-level and conversation-level feedback
  private feedbackService: FeedbackService | null = null

  // Per-connection file watcher registry
  private wsToWatcherRegistry: WeakMap<WebSocket, WatcherRegistry> = new WeakMap()

  constructor(
    private wss: WebSocketServer,
    private sessionManager: SessionManager,
    private channelManager: ChannelManager,
    private db: Db,
    sessionStore?: SessionStore,
    options?: WebSocketHandlerOptions,
  ) {
    this.authHandler = options?.authHandler ?? new AuthHandler(sessionManager, db)
    if (!options?.authHandler) this.authHandler.installAuthMethods()
    this.userService = options?.userService ?? new UserService(db)
    this.providerService = options?.providerService ?? new ProviderService(db)
    this.messageHandler = new MessageHandler(
      channelManager,
      sessionManager,
      db,
      sessionStore,
      options?.mcaManager, // Pass shared McaManager instead of basePath
      options?.llmClient,
      options?.toolExecutor,
      options?.secretsManager,
      undefined, // modelService — default
      undefined, // providerService — default
      undefined, // mcaService — default
      undefined, // usageService — default
      undefined, // usageTrackingService — default
      options?.clock, // Clock inyectable — determinista en modo test (TER-563)
    )

    // Wire the event handler (scheduled events into conversations)
    if (options?.eventHandler) {
      this.messageHandler.setEventHandler(options.eventHandler)
    }

    // Wire PubSubService for persistent channel-to-channel subscriptions
    if (options?.pubSubService) {
      this.pubSubService = options.pubSubService
      this.messageHandler.setPubSubService(options.pubSubService)
    }

    // Wire MCAEventSubscriptionService for high-level topic-based event dispatch
    if (options?.mcaEventSubscriptionService) {
      this.messageHandler.setMCAEventSubscriptionService(options.mcaEventSubscriptionService)
    }

    // Wire agent-usage instrumentation (forwarded to MessageHandler when present)
    if (options?.agentUsageSessionService) {
      this.messageHandler.setAgentUsageSessionService(options.agentUsageSessionService)
    }
    if (options?.toolExecutionService) {
      this.messageHandler.setToolExecutionService(options.toolExecutionService)
    }

    // Wire FeatureFlagService for runtime flag resolution (TER-386 tools.parallel-execution, …).
    if (options?.featureFlagService) {
      this.messageHandler.setFeatureFlagService(options.featureFlagService)
    }

    this.agentUsageHealthDeps = options?.agentUsageHealthDeps ?? null

    // Use injected McaService or fall back to a local instance.
    // Always wire the invalidation callback — the container-registered instance
    // doesn't have it because MessageHandler doesn't exist at DI registration time.
    this.mcaService = options?.mcaService ?? new McaService(db, {
      secretsManager: options?.secretsManager,
      workspaceService: options?.workspaceService ?? undefined,
      volumeService: options?.volumeService ?? undefined,
    })
    this.mcaService.setOnToolCacheInvalidate(
      (agentId) => this.messageHandler.invalidateToolCache(agentId),
    )
    this.modelService = options?.modelService ?? new ModelService(db)
    this.feedbackService = options?.feedbackService ?? new FeedbackService(db, this.pubSubService)
    this.mcaOAuth = options?.mcaOAuth
    this.userAuthManager = options?.authManager
    this.volumeService = options?.volumeService ?? null
    this.workspaceService = options?.workspaceService ?? null

    // Initialize command handlers with dependencies
    const baseDeps = {
      mcaService: this.mcaService,
      sendMessage: this.sendMessage.bind(this),
      sendError: this.sendError.bind(this),
    }

    // Initialize WsRouter with middleware and domain handlers
    this.wsRouter = new WsRouter()
    this.wsRouter.use(loggingMiddleware)
    const setupService = bootSetupService(db, options?.secretsManager ?? defaultSecrets, this.providerService)
    registerProfileDomain(this.wsRouter, {
      db,
      userService: options?.userService ?? null,
      capabilities: (userId: string) =>
        setupService.edition() === "cloud" ? undefined : setupService.capabilitiesWithBackground(userId),
    })
    bootCommunityTelemetry(db, options?.secretsManager ?? defaultSecrets)
    registerSetupDomain(this.wsRouter, {
      db,
      setupService,
      userService: options?.userService ?? null,
      telemetry: getCommunityTelemetry,
    })
    // Community updates (UPD): the manifest check, the notice and Setup > Updates.
    bootUpdates(db)
    registerUpdatesDomain(this.wsRouter, {
      db,
      userService: options?.userService ?? null,
      updates: getUpdateService,
    })
    // Community Admin App (CADM): reload, catalogue, status and Setup from a conversation.
    registerAdminCommunityDomain(this.wsRouter, {
      db,
      setupService,
      userService: options?.userService ?? null,
      telemetry: getCommunityTelemetry,
    })
    registerAgentDomain(this.wsRouter, {
      db,
      providerService: this.providerService,
      workspaceService: options?.workspaceService ?? null,
      modelService: this.modelService,
      mcaService: this.mcaService,
      pubSubService: this.pubSubService ?? null,
    })
    if (options?.workspaceService) {
      registerWorkspaceDomain(this.wsRouter, {
        db,
        workspaceService: options.workspaceService,
        userService: this.userService,
        mcaService: this.mcaService,
        pubSubService: this.pubSubService ?? null,
      })
    }
    if (options?.navbarPinsService) {
      registerNavbarDomain(this.wsRouter, { navbarPinsService: options.navbarPinsService })
    }
    registerProviderDomain(this.wsRouter, {
      db,
      providerService: this.providerService,
      modelService: this.modelService,
    })
    registerChannelDomain(this.wsRouter, {
      channelManager: this.channelManager,
      sessionManager: this.sessionManager,
      pubSubService: this.pubSubService!,
      messageHandler: this.messageHandler,
      workspaceService: options?.workspaceService ?? null,
      db,
      getSessionId: (ws) => this.wsToSession.get(ws),
      letterService: new LetterService(db, new InternalLLMService(db, this.providerService)),
    })
    registerAppDomain(this.wsRouter, {
      db,
      mcaOAuth: options?.mcaOAuth,
      mcaManager: options?.mcaManager,
      workspaceService: options?.workspaceService,
      pubSubService: this.pubSubService ?? null,
      handlePermissionResponse: (requestId, granted, userId) =>
        this.messageHandler.handlePermissionResponse(requestId, granted, userId),
      applyPermissionToPendingRequests: (appId, toolName, permission, userId) =>
        this.messageHandler.applyToolPermissionToPendingRequests(appId, toolName, permission, userId),
      handleFormResponse: (formRequestId, payload, userId) =>
        this.messageHandler.handleFormResponse(formRequestId, payload, userId),
      // Pass the shared McaService so grant/revoke-access trigger onToolCacheInvalidate
      // and active conversations pick up the change without a backend restart.
      mcaService: this.mcaService,
    })
    // flow.* actions. They were registered by the board domain, which is gone
    // (UTT-REQ-1); their handlers keep their files under domains/board/.
    if (this.pubSubService) {
      this.wsRouter.register('flow.subscribe', createSubscribeFlowHandler(this.pubSubService))
      this.wsRouter.register('flow.unsubscribe', createUnsubscribeFlowHandler(this.pubSubService))
      // Flow schedule triggers live in Automate (automate.sync-flow-triggers).
      const flowWebhookService = options?.flowWebhookService
      if (flowWebhookService) {
        this.wsRouter.register('flow.register-webhook', createRegisterWebhookHandler(flowWebhookService, db))
        this.wsRouter.register('flow.cancel-webhook', createCancelWebhookHandler(flowWebhookService, db))
        this.wsRouter.register('flow.get-webhook-url', createGetWebhookUrlHandler(flowWebhookService, db))
      }
      const flowEventService = options?.flowEventService
      if (flowEventService) {
        this.wsRouter.register('flow.register-event', createRegisterEventHandler(flowEventService, db))
        this.wsRouter.register('flow.cancel-event', createCancelEventHandler(flowEventService, db))
        this.wsRouter.register('flow.list-event-triggers', createListEventTriggersHandler(flowEventService, db))
      }
    }
    registerAdminDomain(this.wsRouter, {
      db,
      userService: options?.userService ?? null,
      identityService: options?.identityService ?? null,
      sessionService: options?.sessionService ?? null,
      stripePaymentService: options?.stripePaymentService ?? null,
      // Without this, admin.resolve-access-request's `pubsub?.broadcastToUser` is a
      // silent no-op → the requester never gets the access-granted/denied push
      // (toast + unblock). Same class as the FASE6a billing-domain wiring gap.
      pubSubService: this.pubSubService,
    })
    registerAdminApiDomain(this.wsRouter, {
      sessionManager: this.sessionManager,
      db,
      mcaService: this.mcaService,
      mcaManager: options?.mcaManager,
      workspaceService: options?.workspaceService,
      // User management (admin-api.users-*) — same UserService instance the
      // admin UI domain uses (tn_h3KIMygPUs0nvl5F).
      userService: options?.userService ?? null,
      // copy-app-auth admin replica (tn_aGVdSrVwIJi9mfvc): credential store access
      authManager: options?.authManager ?? null,
      featureFlagService: options?.featureFlagService ?? null,
      agentUsageHealthDeps: options?.agentUsageHealthDeps ?? null,
      latitudeSignalIndex: options?.latitudeSignalIndex ?? null,
      latitudeReadClient: options?.latitudeReadClient ?? null,
      getVoiceLoop: options?.getVoiceLoop ?? null,
      pubSubService: this.pubSubService ?? null,
      // Token usage per conversation (admin-api.channel-token-budget). Built
      // directly from db — same instance shape MessageHandler falls back to.
      usageService: new UsageService(db),
    })
    // billing domain: billing.* (user-facing payment-method vaulting). Only
    // registered when Stripe is wired — otherwise the actions stay absent.
    if (options?.stripePaymentService) {
      registerBillingDomain(this.wsRouter, {
        db,
        userService: options?.userService ?? null,
        stripePaymentService: options.stripePaymentService,
        pubSubService: this.pubSubService,
      })
    }
    if (options?.volumeService) {
      registerFileWatcherDomain(this.wsRouter, {
        db,
        volumeService: options.volumeService,
        workspaceService: options?.workspaceService ?? null,
        pubSubService: this.pubSubService!,
        getSessionId: (ws) => this.wsToSession.get(ws),
        getRegistry: (ws) => this.getOrCreateWatcherRegistry(ws),
      })
    }

    // skill domain: skill.* (always available)
    registerSkillDomain(this.wsRouter, {
      db,
      skillService: options?.skillService ?? null,
    })

    // project domain: project.set-channel-project (always available)
    registerProjectDomain(this.wsRouter, { db })

    // desktop-state domain: desktop-state.get / desktop-state.save (always available)
    registerDesktopStateDomain(this.wsRouter, {
      db,
      desktopStateService: options?.desktopStateService ?? null,
    })

    // automate domain: automate.* — starters (scheduler/webhook/event × actions)
    if (options?.workspaceService) {
      registerAutomateDomain(this.wsRouter, {
        db,
        workspaceService: options.workspaceService,
        runner: options.automateRunner ?? null,
      })
      // Artifact catalog (docs/specs/tasks/artifacts.md) — read-only, same deps
      registerArtifactDomain(this.wsRouter, { db, workspaceService: options.workspaceService })
    }

    // terminal domain: PTY-based interactive terminal. Only with a PtyManager:
    // register() subscribes to ptyManager.onChange at once, so without one
    // (TestServer, e2e:ws) the whole handler used to throw on construction.
    if (options?.ptyManager) {
      registerTerminalDomain(this.wsRouter, {
        pubSubService: options.pubSubService!,
        ptyManager: options.ptyManager,
        mcaService: this.mcaService,
        mcaManager: options.mcaManager!,
        db,
        stream: options.terminalStream ?? null,
        providerService: this.providerService,
      })
    }

    // ui domain: live mirror of the user's desktop + window commands
    // (spec 20261022_ui-state-mca.md). The manager is handler-owned so the
    // whole stack shares one mirror, and the WS-close hook below feeds it
    // session lifecycle (REQ-2 offline marking).
    this.uiStateManager = new UiStateManager()
    registerUiDomain(this.wsRouter, {
      db,
      pubSubService: this.pubSubService,
      uiStateManager: this.uiStateManager,
      ptyManager: options?.ptyManager ?? null,
    })

    // stream domain: stream.ticket — the MCA streams data plane (spec MCS-REQ-7)
    registerStreamDomain(this.wsRouter, { getRelay: options?.getStreamRelay ?? (() => null) })

    // fs-browser domain: fs.list (requires both volumeService and workspaceService)
    if (options?.volumeService && options?.workspaceService) {
      registerFsBrowserDomain(this.wsRouter, {
        db,
        volumeService: options.volumeService,
        workspaceService: options.workspaceService,
      })
    }

    // file-share domain: file.share / file.unshare (always available when volumeService present)
    if (options?.volumeService) {
      registerFileShareDomain(this.wsRouter, {
        db,
        shareService: options?.shareService ?? new ShareService(db),
      })
    }

    // share domain: share.create / share.get / share.revoke — WS replacement for
    // the REST /api/share endpoints (public share links, UI + MCA tools alike)
    registerShareDomain(this.wsRouter, {
      db,
      shareService: options?.shareService ?? new ShareService(db),
    })

    // feature-flag domain: featureFlags.* (always available)
    registerFeatureFlagDomain(this.wsRouter, {
      db,
      userService: options?.userService ?? null,
      workspaceService: options?.workspaceService ?? null,
      featureFlagService: options?.featureFlagService ?? null,
    })

    // subscriptions domain: mca.subscribe-to-events / mca.unsubscribe-from-events / mca.list-event-subscriptions
    if (options?.mcaEventSubscriptionService) {
      registerSubscriptionsDomain(this.wsRouter, {
        mcaEventSubscriptionService: options.mcaEventSubscriptionService,
        channelManager: this.channelManager,
        db,
      })
    }

    // feedback domain: conversation.message.feedback / conversation.message.action / conversation.feedback
    if (this.feedbackService && options?.mcaManager) {
      registerFeedbackDomain(this.wsRouter, {
        db,
        feedbackService: this.feedbackService,
        mcaManager: options.mcaManager,
        pubSubService: this.pubSubService ?? null,
      })
    }

    // user-api domain: user-api.my-usage-* (self-service usage queries).
    // The domain existed since #82ac0c6c3 but was never wired into the router —
    // its actions were unreachable. Registered unconditionally: it only needs
    // `db` and every handler forces userId = ctx.userId (self-scope by design).
    registerUserApiDomain(this.wsRouter, db)

    // Handle new connections
    this.wss.on("connection", (ws, request) => this.handleConnection(ws, request as IncomingMessage))

    log.info("WebSocketHandler initialized")
  }

  /**
   * Get the agent wake-up callback for EventHandler
   * This allows scheduled events to trigger agent responses
   */
  getAgentWakeUpCallback(): AgentWakeUpCallback {
    return (channelId, agentId, message, triggerKind) => {
      // Propagate the real origin (scheduled / event_subscription / …) so the
      // session records it instead of masquerading as user_message. TER-650.
      return this.messageHandler.processAgentResponse(
        channelId,
        agentId,
        message,
        undefined,
        undefined,
        triggerKind,
      )
    }
  }

  /** Wired after construction: the register wakes agents through this handler. @spec DECI-REQ-9 */
  setDecisionService(db: Db, decisions: DecisionService): void {
    this.messageHandler.setDecisionService(decisions)
    registerDecisionDomain(this.wsRouter, {
      db,
      decisions,
      keepVoiceNote: (userId, data, mimeType) => this.messageHandler.keepVoiceNote(userId, data, mimeType),
    })
  }

  /** @spec PREQ-REQ-6 */
  setAppRequestService(db: Db, requests: AppRequestService): void {
    registerAppRequestDomain(this.wsRouter, {
      db,
      requests,
      keepVoiceNote: (userId, data, mimeType) => this.messageHandler.keepVoiceNote(userId, data, mimeType),
    })
  }

  /** @spec WAIT-REQ-1 */
  setWaitingService(db: Db, waiting: WaitingService): void {
    this.messageHandler.setWaitingService(waiting)
    registerWaitingDomain(this.wsRouter, db, waiting)
  }

  getWsRouter(): WsRouter {
    return this.wsRouter
  }

  getMessageHandler(): MessageHandler {
    return this.messageHandler
  }

  /**
   * Resolve the real client IP from the HTTP upgrade request.
   * Respects X-Forwarded-For (set by nginx/proxy in front of the backend).
   */
  private resolveIp(request: IncomingMessage): string {
    const forwarded = request.headers["x-forwarded-for"]
    if (forwarded) {
      // X-Forwarded-For can be a comma-separated list; first entry is the client
      const first = Array.isArray(forwarded) ? forwarded[0] : forwarded.split(",")[0]
      return first.trim()
    }
    return request.socket?.remoteAddress ?? "unknown"
  }

  /**
   * Collect the handshake fingerprint of a socket: client IP and User-Agent,
   * the upgrade path, whether it carried a session cookie, and — once the
   * connection has been given up on — what the client actually did (type of its
   * first frame and total frame count). An auth-timeout storm used to be
   * unattributable: nginx sees every client as the internal proxy and the
   * backend logged only the IP. With this a storm can be pinned to a specific
   * browser/version and to the shape of the bug — `firstFrame: null` is a tab
   * reconnecting without a token (revoked or expired session), `firstFrame:
   * "ping"` is a keepalive loop that never attempts auth. TER-564.
   */
  private handshakeMeta(ws: WebSocket, ip: string, path: string) {
    const handshake = this.wsHandshake.get(ws)
    return {
      ip,
      userAgent: this.wsToUserAgent.get(ws) ?? null,
      path,
      hasCookie: this.wsToCookieToken.get(ws) !== null,
      firstFrame: handshake?.firstFrame ?? null,
      frames: handshake?.frames ?? 0,
    }
  }

  /**
   * Parse and route a single inbound WebSocket frame. Runs inside the per-message
   * isolation scope set by the `ws.on("message")` listener, so any error captured
   * here already carries the connection's user identity.
   */
  private async handleSocketMessage(ws: WebSocket, data: RawData): Promise<void> {
    const rawData = data.toString()
    const receivedBytes = Buffer.byteLength(rawData, "utf8")

    let message: any
    try {
      message = JSON.parse(rawData)
      if (message.type !== "ping") {
        log.debug({ preview: JSON.stringify(message).substring(0, 200) }, "Message received")
      }

      // TER-564: record the first frame of an unauthenticated socket. This is the
      // fingerprint that tells a token-less reconnect (firstFrame null at timeout)
      // apart from a keepalive loop that never attempts auth (firstFrame "ping").
      const handshake = this.wsHandshake.get(ws)
      if (handshake) {
        handshake.frames += 1
        if (handshake.firstFrame === null && typeof message?.type === "string") {
          handshake.firstFrame = message.type
        }
      }

      if (!isClientMessage(message)) {
        log.warn({ message: JSON.stringify(message) }, "Message failed validation")
        throw new Error("Invalid message format")
      }

      // Send message_ack for messages that need it (have requestId and are large or request ACK)
      const needsAck =
        message.type === "send_message" &&
        (message as any).requestId &&
        (receivedBytes > 10240 || (message as any).requireAck)

      if (needsAck) {
        this.sendMessage(ws, {
          type: "message_ack",
          requestId: (message as any).requestId,
          seq: (message as any).seq,
          receivedBytes,
          status: "received",
          serverTime: Date.now(),
        })
      }

      await this.handleClientMessage(ws, message)
    } catch (error) {
      log.error({ err: error }, "Error handling message")
      reportError(error, { area: "handleClientMessage", extra: { messageType: message?.type } })
      const normalized = normalizeError(error)
      this.sendError(ws, "INVALID_MESSAGE", normalized.userMessage)
    }
  }

  /**
   * Handle new WebSocket connection
   */
  private handleConnection(ws: WebSocket, request: IncomingMessage): void {
    const ip = this.resolveIp(request)
    this.wsToIp.set(ws, ip)
    // Capture User-Agent at handshake (null when absent — e.g. raw WS clients)
    const rawUa = request.headers["user-agent"]
    this.wsToUserAgent.set(ws, Array.isArray(rawUa) ? rawUa[0] : (rawUa ?? null))
    this.wsDevAutologin.set(ws, isDevAutologinRequestAllowed(request))
    // Capture the httpOnly session cookie at handshake (F2): a web client
    // reloading the page has no in-memory token and authenticates with
    // method "cookie". Null when absent — native/raw clients never use it.
    this.wsToCookieToken.set(ws, upgradeCookieToken(request, config.security.corsAllowedOrigins))
    this.wsHandshake.set(ws, { firstFrame: null, frames: 0 })
    // The upgrade path tells apart the main app socket (/ws) from the terminal
    // and remote sockets, which have their own reconnect behaviour.
    const upgradePath = (request.url ?? "").split("?")[0]
    log.info(this.handshakeMeta(ws, ip, upgradePath), "New WebSocket connection")

    // Connection must authenticate within 30 seconds
    const authTimeout = setTimeout(() => {
      if (!this.wsToSession.has(ws)) {
        log.warn(this.handshakeMeta(ws, ip, upgradePath), "Authentication timeout - closing connection")
        this.sendMessage(ws, {
          type: "auth_error",
          error: "Authentication timeout",
        })
        ws.close()
      }
    }, 30000)

    // Handle incoming messages
    ws.on("message", async (data) => {
      // Per-message isolation scope: every error captured while handling THIS
      // message (manual via captureException or automatic) inherits the user, and
      // concurrent messages from different users get independent scopes so one
      // user's identity never bleeds onto another's errors. Teros is a raw WS
      // server with no framework request-isolation, so we set it explicitly.
      // userId is undefined before auth (the first message is the handshake) —
      // correct: no identity to attach yet.
      const sessionId = this.wsToSession.get(ws)
      const userId = sessionId ? this.sessionManager.getSession(sessionId)?.userId : undefined
      await runWithRequestContext({ userId }, () => this.handleSocketMessage(ws, data))
    })

    // Handle disconnection
    ws.on("close", () => {
      clearTimeout(authTimeout)
      this.handleDisconnection(ws)
    })

    // Handle errors
    ws.on("error", (error) => {
      log.error({ err: error }, "WebSocket error")
    })
  }

  /**
   * Handle client message - routes to appropriate handler
   */
  private async handleClientMessage(ws: WebSocket, message: ClientMessage): Promise<void> {
    const logger = getWsLogger()
    const ip = this.wsToIp.get(ws) ?? "unknown"

    // Auth messages don't require existing session
    // Logging happens inside handleAuth where userId/sessionId are available
    if (message.type === "auth") {
      await this.handleAuth(ws, message, ip)
      return
    }

    // Ping messages - respond immediately with pong (no auth required for keepalive)
    if (message.type === "ping") {
      // Track keepalive liveness separately from real activity (TER-564)
      const pingSessionId = this.wsToSession.get(ws)
      if (pingSessionId) this.sessionManager.updatePing(pingSessionId)
      this.sendMessage(ws, {
        type: "pong",
        clientTime: (message as any).clientTime,
        serverTime: Date.now(),
      })
      return
    }

    // All other messages require authenticated session
    const sessionId = this.wsToSession.get(ws)
    if (!sessionId) {
      this.sendError(ws, "UNAUTHORIZED", "Not authenticated")
      return
    }

    const session = this.sessionManager.getSession(sessionId)
    if (!session) {
      this.sendError(ws, "SESSION_EXPIRED", "Session not found")
      ws.close()
      return
    }

    // Update activity
    this.sessionManager.updateActivity(sessionId)

    // WsFramework messages — dispatched to WsRouter (logged by loggingMiddleware)
    if (isWsRequest(message)) {
      const req = message as import("@teros/shared").WsRequest

      // Block users without platform access
      const hasAccess = await this.userService.hasAccess(session.userId)
      if (!hasAccess) {
        this.sendError(ws, "ACCESS_DENIED", "Platform access not granted. You are on the waitlist.")
        return
      }

      // ws is injected into ctx so handlers that need raw socket access (channel domain) can use it
      // sessionToken is included so impersonation handlers can hash it without client involvement
      const sessionToken = this.wsToToken.get(ws)
      const ctx = { userId: session.userId, sessionId: sessionId!, ws, ip, sessionToken }
      await this.wsRouter.dispatch(ws, ctx, req.requestId, req.action, req.data ?? {})
      return
    }

    // Unknown message type — log it
    logger.write({
      ts: new Date().toISOString(),
      ip,
      userId: session.userId,
      sessionId,
      action: `unknown:${(message as any).type ?? "?"}`,
      inputBytes: jsonBytes(message),
      outputBytes: 0,
      durationMs: 0,
      status: "error",
      errorCode: "UNKNOWN_MESSAGE_TYPE",
      errorMsg: `Unknown message type: ${(message as any).type}`,
    })
    this.sendError(ws, "UNKNOWN_MESSAGE_TYPE", `Unknown message type: ${(message as any).type}`)
  }

  /**
   * Handle authentication
   */
  private async handleAuth(ws: WebSocket, message: AuthMessage, ip: string): Promise<void> {
    const logger = getWsLogger()
    const start = Date.now()
    const inputBytes = jsonBytes(message)
    // Hoisted out of the try so the catch block can also stamp the audit row.
    const rawUa = this.wsToUserAgent.get(ws)

    try {
      // F2 cookie auth: the frame carries no token — resolve it from the
      // teros_session cookie captured at the WS upgrade request. Same
      // validation path as method "token" (AuthHandler → session-service).
      // A frame claiming method "cookie" on a connection whose handshake
      // carried no cookie is rejected like any invalid token.
      const authMessage: AuthMessage =
        message.method === "cookie"
          ? (({ type: "auth", method: "token", sessionToken: this.wsToCookieToken.get(ws) ?? "" }) as AuthMessage)
          : message
      const result = await this.authHandler.authenticate(authMessage, {
        ipAddress: ip,
        userAgent: rawUa ?? undefined,
        devAutologin: this.wsDevAutologin.get(ws) === true,
      })
      const cookieAuth = message.method === "cookie"

      // Handle Google OAuth init - returns URL instead of session
      if (result.url && result.state) {
        this.sendMessage(ws, {
          type: "google_auth_url",
          url: result.url,
          state: result.state,
        })
        logger.write({
          ts: new Date().toISOString(),
          ip,
          userId: "anon",
          sessionId: "anon",
          userAgent: rawUa ?? null,
          action: "auth:oauth-init",
          inputBytes,
          outputBytes: 0,
          durationMs: Date.now() - start,
          status: "ok",
        })
        return
      }

      if (!result.success) {
        this.sendMessage(ws, {
          type: "auth_error",
          error: result.error || "Authentication failed",
          ...(result.errorCode ? { errorCode: result.errorCode } : {}),
          ...(result.emailVerification ? { emailVerification: result.emailVerification } : {}),
          ...(result.passwordReset ? { passwordReset: result.passwordReset } : {}),
        })
        logger.write({
          ts: new Date().toISOString(),
          ip,
          userId: "anon",
          sessionId: "anon",
          userAgent: rawUa ?? null,
          action: "auth",
          inputBytes,
          outputBytes: 0,
          durationMs: Date.now() - start,
          status: "error",
          errorCode: "AUTH_FAILED",
          errorMsg: result.error ?? "Authentication failed",
        })
        // A pending email verification or password reset keeps the socket so the
        // client can send the code (or retry a mistyped one) and the next step
        // without reconnecting; the auth timeout still applies. (PWR-REQ-6)
        if (
          !result.errorCode?.startsWith("email_verification") &&
          !result.errorCode?.startsWith("password_reset")
        ) {
          ws.close()
        }
        return
      }

      // Create session (handshake metadata: ip + user-agent)
      const session = this.sessionManager.createSession(result.userId!, ws, {
        ip,
        userAgent: this.wsToUserAgent.get(ws) ?? null,
      })
      this.wsToSession.set(ws, session.sessionId)
      // Store raw token so impersonation handlers can hash it
      this.wsToToken.set(ws, result.sessionToken!)

      // Send success
      // F2: on cookie auth the sessionToken is deliberately omitted — the
      // client that couldn't read the token from the httpOnly cookie must not
      // receive it here either (a same-origin script can open a WS and send
      // method "cookie" just as easily as it can fetch /auth/session).
      this.sendMessage(ws, {
        type: "auth_success",
        userId: result.userId!,
        ...(cookieAuth ? {} : { sessionToken: result.sessionToken! }),
        role: (result.user?.role || "user") as "user" | "admin" | "super",
        user: result.user ? {
          profile: result.user.profile,
          termsAcceptedAt: result.user.termsAcceptedAt,
          onboardingCompletedAt: result.user.onboardingCompletedAt,
          accessGranted: result.user.accessGranted,
          // ONB-REQ-1: the app needs the edition before its first post-login screen.
          edition: TEROS_EDITION,
        } : undefined,
        ...(result.impersonation ? { impersonation: result.impersonation } : {}),
      })

      // Send connection_ack with protocol configuration
      this.sendMessage(ws, {
        type: "connection_ack",
        sessionId: session.sessionId,
        serverTime: Date.now(),
        config: {
          pingIntervalMs: 30000, // Client should ping every 30s
          pongTimeoutMs: 10000, // Client should wait max 10s for pong
          maxMessageSizeBytes: 10485760, // 10MB max message size
          ackRequiredAboveBytes: 10240, // ACK for messages > 10KB
        },
        serverVersion: "2.0.0",
      })

      logger.write({
        ts: new Date().toISOString(),
        ip,
        userId: result.userId!,
        sessionId: session.sessionId,
        userAgent: rawUa ?? null,
        action: "auth",
        inputBytes,
        outputBytes: 0,
        durationMs: Date.now() - start,
        status: "ok",
      })

      log.info({ userId: result.userId, ip }, "User authenticated")
    } catch (error) {
      log.error({ err: error }, "Auth error")
      const errorMessage = error instanceof Error ? error.message : "Authentication failed"
      logger.write({
        ts: new Date().toISOString(),
        ip,
        userId: "anon",
        sessionId: "anon",
        userAgent: rawUa ?? null,
        action: "auth",
        inputBytes,
        outputBytes: 0,
        durationMs: Date.now() - start,
        status: "error",
        errorCode: "AUTH_EXCEPTION",
        errorMsg: errorMessage.slice(0, 200),
      })
      this.sendMessage(ws, {
        type: "auth_error",
        error: errorMessage,
      })
      ws.close()
    }
  }

  /**
   * Handle disconnection
   */
  private handleDisconnection(ws: WebSocket): void {
    const sessionId = this.wsToSession.get(ws)
    if (sessionId) {
      // Pending permission requests are intentionally NOT cleared here: with no
      // auto-deny countdown, a request waits for the user indefinitely. The
      // in-memory pending (and its parked resolver promise) survives the
      // disconnect so that on reconnect restorePendingApprovals re-broadcasts
      // it and handleResponse resolves the ORIGINAL promise — the live agent
      // turn continues instead of being denied out from under the user.
      this.sessionManager.removeSession(sessionId)
      // ui.* domain: unbind the session from the desktop mirror so its devices
      // start the offline countdown (REQ-2 — grace, then eviction by the sweep).
      this.uiStateManager?.dropSession(sessionId)
    }
    this.wsToToken.delete(ws)
    // Clean up any file watchers for this connection
    // (PubSubService topic subscriptions are cleaned up via sessionManager.removeSession → pubSubService.unregisterSession)
    const registry = this.wsToWatcherRegistry.get(ws)
    if (registry) {
      cleanupWatcherRegistry(registry)
      this.wsToWatcherRegistry.delete(ws)
    }
    log.info("WebSocket disconnected")
  }

  /**
   * Get or lazily create a WatcherRegistry for this WS connection.
   * Each connection gets its own isolated registry.
   */
  private getOrCreateWatcherRegistry(ws: WebSocket): WatcherRegistry {
    let registry = this.wsToWatcherRegistry.get(ws)
    if (!registry) {
      registry = createWatcherRegistry()
      this.wsToWatcherRegistry.set(ws, registry)
    }
    return registry
  }

  /**
   * Send message to WebSocket
   */
  sendMessage(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(message))
    }
  }

  /**
   * Send error message
   */
  private sendError(ws: WebSocket, code: string, message: string): void {
    this.sendMessage(ws, {
      type: "error",
      code,
      message,
    })
  }
}
