/**
 * MCA Manifest Schema
 *
 * Defines the structure and validation for MCA manifest.json files.
 * This is the source of truth for what an MCA can declare.
 *
 * IMPORTANT: This schema must be kept in sync with:
 * - mcas/<mca-id>/manifest.json files
 * - packages/backend/src/scripts/sync-mcas.ts
 * - Database mca_catalog collection structure
 */

import { z } from 'zod'
import { AppGrantHookSchema, AppNetworkSchema } from './app-manifest-flags';

// ============================================================================
// AUTHOR
// ============================================================================

export const MCAAuthorSchema = z.object({
  name: z.string().min(1, 'Author name is required'),
  email: z.string().email('Invalid email format').optional(),
  url: z.string().url('Invalid URL format').optional(),
});
export type MCAAuthor = z.infer<typeof MCAAuthorSchema>;

// ============================================================================
// AVAILABILITY
// ============================================================================

export const MCARoleSchema = z.enum(['user', 'admin', 'super']);
export type MCARole = z.infer<typeof MCARoleSchema>;

export const MCAAvailabilitySchema = z.object({
  /** Whether the MCA is enabled and can be used */
  enabled: z.boolean(),
  /** Whether multiple instances can be created (e.g., multiple Gmail accounts) */
  multi: z.boolean(),
  /** Whether this is a system MCA (auto-installed, cannot be uninstalled) */
  system: z.boolean(),
  /** Whether to hide from the App Store catalog */
  hidden: z.boolean().default(false),
  /**
   * System-capability default (v1.4.4): for system MCAs, whether the
   * capability is ON for every agent unless the agent opts out
   * (agent.disabledSystemApps) — the default for ambient + toggleable
   * capabilities (memory, tasks, automate, workflows…).
   * When false, the capability is OFF unless the agent opts IN
   * (agent.enabledSystemApps) — used by the power capabilities
   * (terminal, filesystem, browser, ui). Absent = true (default ON),
   * so existing manifests are unaffected.
   */
  defaultEnabled: z.boolean().default(true),
  /** Minimum role required to use this MCA */
  role: MCARoleSchema,
  /**
   * Editions that offer this MCA. Absent = every edition. On any other edition
   * the sync stores it disabled, so it is neither listed nor installable.
   * @spec CADM-REQ-1
   */
  editions: z.array(z.enum(['self-hosted', 'cloud'])).optional(),
});
export type MCAAvailability = z.infer<typeof MCAAvailabilitySchema>;

// ============================================================================
// AUTH CONFIGURATION
// ============================================================================

export const MCAAuthTypeSchema = z.enum(['oauth2', 'api-key', 'none', 'github-app', 'agent']);
export type MCAAuthType = z.infer<typeof MCAAuthTypeSchema>;

// Base auth schema
const MCAAuthBaseSchema = z.object({
  type: MCAAuthTypeSchema,
  /** System-level secrets (OAuth client credentials, shared API keys) */
  systemSecrets: z.array(z.string()).optional(),
  /** User-level secrets (OAuth tokens, personal API keys) */
  userSecrets: z.array(z.string()).optional(),
  /**
   * Alternative system-secret groups — api-key only (enforced in
   * superRefine). For MCAs with more than one valid credential combination
   * (transport modes), e.g. mca.teros.email: Stalwart Lab proxy
   * (STALWART_LAB_URL/USER/PASS) vs direct admin token
   * (STALWART_BASE_URL/ADMIN_TOKEN). Each group is one complete,
   * self-sufficient combination: the MCA is 'configured' when ALL
   * non-grouped systemSecrets are present AND at least one group is
   * complete. Every grouped secret must also appear in `systemSecrets` —
   * the flat list remains the complete inventory (secret injection, admin
   * UI) — enforced in superRefine.
   */
  systemSecretsAny: z.array(z.array(z.string().min(1)).min(1)).min(1).optional(),
  /**
   * Default (absent/true): for api-key MCAs with system secrets, userSecrets
   * are an optional override of the shared credential (hybrid model,
   * 2026-10-26). `false` makes them complementary: mandatory even when the
   * system secrets are complete — e.g. mca.teros.email needs MAIL_ACCOUNT
   * (the mailbox identity) regardless of the transport mode.
   */
  userSecretsOptional: z.boolean().optional(),
  /**
   * Subset of userSecrets that are individually required (api-key only,
   * enforced in superRefine). Absent = all of them (the historic rule).
   * Use with userSecretsOptional:false when some declared user secrets are
   * optional overrides of a derived value — e.g. mca.teros.email declares
   * MAIL_PASSWORD (overrides the derived password) and MAIL_FROM_NAME
   * (cosmetic) but only requires MAIL_ACCOUNT.
   */
  userSecretsRequired: z.array(z.string().min(1)).min(1).optional(),
});

// Extra field schema for OAuth apps (e.g., TEAM_ID in Figma)
const MCAAuthExtraFieldSchema = z.object({
  /** Internal field name used as credential key (e.g., 'TEAM_ID') */
  name: z.string().min(1),
  /** Human-readable label for UI (e.g., 'Team ID') */
  label: z.string().optional(),
  /** Input type */
  type: z.enum(['text', 'password']).default('text'),
  /** Whether the field is required */
  required: z.boolean().default(false),
  /** Placeholder text */
  placeholder: z.string().optional(),
  /** Hint/help text shown below the input */
  hint: z.string().optional(),
});

// OAuth2 specific fields
const MCAAuthOAuth2Schema = MCAAuthBaseSchema.extend({
  type: z.literal('oauth2'),
  /** OAuth provider identifier (e.g., 'google', 'microsoft') */
  provider: z.string().optional(),
  /** OAuth2 authorization URL */
  authorizeUrl: z.string().url('Invalid authorize URL'),
  /** OAuth2 token exchange URL */
  tokenUrl: z.string().url('Invalid token URL'),
  /** OAuth2 scopes to request (always included in authorization) */
  scopes: z.array(z.string()).min(1, 'At least one scope is required for OAuth2'),
  /** OAuth2 optional scopes (user can grant/deny individually) */
  optionalScopes: z.array(z.string()).optional(),
  /** Separator used to join scopes (defaults to ' ', use ',' for providers like Athom/Homey) */
  scopeSeparator: z.string().optional(),
  /** Whether to use PKCE (for public clients without client_secret) */
  pkce: z.boolean().default(false),
  /** Required system secrets for OAuth2. CLIENT_ID is always required; CLIENT_SECRET is optional for public PKCE clients (token_endpoint_auth_method = 'none'). */
  systemSecrets: z
    .array(z.string())
    .refine(
      (secrets) => secrets.includes('CLIENT_ID'),
      'OAuth2 requires CLIENT_ID in systemSecrets',
    ),
  /** Required user secrets for OAuth2. ACCESS_TOKEN is always required; REFRESH_TOKEN is optional for providers that do not issue refresh tokens. */
  userSecrets: z
    .array(z.string())
    .refine(
      (secrets) => secrets.includes('ACCESS_TOKEN'),
      'OAuth2 requires ACCESS_TOKEN in userSecrets',
    ),
  /**
   * Extra user-configurable fields for OAuth apps.
   * These appear as editable inputs in the UI alongside the OAuth connect button.
   * Values are stored merged with OAuth tokens (without overwriting them).
   * Example: TEAM_ID in Figma (not obtainable via OAuth but needed for some API calls).
   */
  extraFields: z.array(MCAAuthExtraFieldSchema).optional(),
});

// API Key specific fields (validation done in refinement below)
const MCAAuthApiKeySchema = MCAAuthBaseSchema.extend({
  type: z.literal('api-key'),
});

// No auth
const MCAAuthNoneSchema = MCAAuthBaseSchema.extend({
  type: z.literal('none'),
});

// Agent-managed auth: the agent itself links/unlinks the session using
// the MCA tools (e.g. WhatsApp pairing code). Teros stores no
// credentials; the live state is reported by the MCA through its health check
// (`auth` field of HealthCheckResult).
const MCAAuthAgentSchema = MCAAuthBaseSchema.extend({
  type: z.literal('agent'),
  /** Text shown to the user in the Authentication panel explaining how to connect (ask the agent for it). */
  instructions: z.string().optional(),
});

// GitHub App. Two modes:
//
//   1. Server-to-server (legacy — `userOAuth: false`): Teros owns the App;
//      identity is `Teros[bot]`. The install callback persists
//      `INSTALLATION_ID` in user secrets (backend `handleInstallation`).
//      No manifest uses this mode today.
//
//   2. User-to-server (`userOAuth: true`): GitHub App with "Request user
//      authorization (OAuth) during installation" enabled. Each user obtains
//      their own `user_access_token` (8h) + `refresh_token` (6 months).
//      Actions appear signed by the human user. Every user keeps
//      USER_ACCESS_TOKEN + USER_REFRESH_TOKEN + USER_TOKEN_EXPIRES_AT +
//      USER_LOGIN. (`installation_id` is still captured best-effort from the
//      callback by the backend for the frontend "manage installation" link,
//      but the MCA neither declares nor reads it — task_16d9e3d1ee40658d.)
const MCAAuthGitHubAppSchemaBase = MCAAuthBaseSchema.extend({
  type: z.literal('github-app'),
  /** Provider — fixed to 'github' for now. */
  provider: z.literal('github'),
  /** Public slug of the App on github.com (`https://github.com/apps/<slug>`). */
  appSlug: z.string().min(1, 'appSlug is required'),
  /**
   * If true, the GitHub App has "Request user authorization (OAuth) during
   * installation" enabled. The callback returns `code + installation_id +
   * state` and Teros uses the standard OAuth2 flow to obtain a per-user
   * access_token. If false (legacy), only `installation_id + state` is
   * processed and identity is `Teros[bot]`.
   */
  userOAuth: z.boolean().default(false),
  /** OAuth2 token endpoint — required when userOAuth=true. */
  tokenUrl: z.string().url('Invalid tokenUrl').optional(),
  /**
   * Permissions the App requests at registration. Must match the App config
   * on github.com — the schema does not enforce that match, but mismatches
   * surface as 403 INSUFFICIENT_PERMISSIONS at runtime.
   */
  permissions: z.record(z.string(), z.enum(['read', 'write', 'admin'])),
  /** Webhook events subscribed by the App. */
  events: z.array(z.string()).default([]),
  /**
   * Required system secrets. The private key + webhook secret live in
   * Infisical; never serialized to disk in the MCA repo. When userOAuth=true,
   * GITHUB_APP_CLIENT_SECRET is also required (validated by superRefine).
   */
  systemSecrets: z
    .array(z.string())
    .refine(
      (s) =>
        s.includes('GITHUB_APP_ID') &&
        s.includes('GITHUB_APP_PRIVATE_KEY') &&
        s.includes('GITHUB_APP_WEBHOOK_SECRET'),
      'github-app requires GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY, GITHUB_APP_WEBHOOK_SECRET in systemSecrets',
    ),
  /**
   * Per-user secrets stored after the OAuth/install callback. Requirements
   * are mode-dependent and enforced at the union level (superRefine):
   * `userOAuth: true` requires USER_ACCESS_TOKEN; the legacy server-to-server
   * mode (`userOAuth: false`) requires INSTALLATION_ID. INSTALLATION_ID is
   * NOT required in userOAuth mode — the backend captures `installation_id`
   * best-effort for the frontend manage link, but the MCA neither declares
   * nor reads it (task_16d9e3d1ee40658d).
   */
  userSecrets: z.array(z.string()),
});

// Combined auth schema with discriminated union (uses the base schema for
// github-app — userOAuth-specific refinements are applied below at the
// union level so we can keep the `discriminatedUnion` happy with plain
// ZodObjects).
const MCAAuthSchemaBase = z.discriminatedUnion('type', [
  MCAAuthOAuth2Schema,
  MCAAuthApiKeySchema,
  MCAAuthNoneSchema,
  MCAAuthAgentSchema,
  MCAAuthGitHubAppSchemaBase,
]);

// Refinements applied at the union level
export const MCAAuthSchema = MCAAuthSchemaBase.superRefine((auth, ctx) => {
  // api-key requires at least one secret
  if (auth.type === 'api-key') {
    if ((auth.systemSecrets?.length ?? 0) + (auth.userSecrets?.length ?? 0) === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'api-key auth requires at least one secret (systemSecrets or userSecrets)',
      });
    }
    // Alternative system-secret groups: membership + non-empty validation.
    // systemSecrets stays the complete inventory — every grouped secret must
    // be declared there too, so secret injection and the admin UI keep
    // working off the flat list alone.
    if (auth.systemSecretsAny && auth.systemSecretsAny.length > 0) {
      const declared = new Set(auth.systemSecrets ?? []);
      auth.systemSecretsAny.forEach((group, i) => {
        const missing = group.filter((s) => !declared.has(s));
        if (missing.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `systemSecretsAny[${i}] has secrets not declared in systemSecrets: ${missing.join(', ')}`,
            path: ['systemSecretsAny'],
          });
        }
      });
    }
    // userSecretsRequired must be a subset of userSecrets (api-key only).
    // Absent = all declared userSecrets are required (the historic rule).
    if (auth.type === 'api-key' && auth.userSecretsRequired && auth.userSecretsRequired.length > 0) {
      const declared = new Set(auth.userSecrets ?? []);
      const notDeclared = auth.userSecretsRequired.filter((s) => !declared.has(s));
      if (notDeclared.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `userSecretsRequired has secrets not declared in userSecrets: ${notDeclared.join(', ')}`,
          path: ['userSecretsRequired'],
        });
      }
    }
  }
  // userSecretsRequired is api-key only — oauth2/github-app have their own
  // mandatory user secrets (ACCESS_TOKEN, USER_ACCESS_TOKEN) refined above.
  if (auth.type !== 'api-key' && auth.userSecretsRequired && auth.userSecretsRequired.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `userSecretsRequired is only valid for api-key auth (found type '${auth.type}')`,
      path: ['userSecretsRequired'],
    });
  }
  // systemSecretsAny is api-key only — other auth types have their own
  // completeness rules (oauth2 client credentials, github-app private key)
  // where 'any group' semantics would be meaningless.
  if (auth.type !== 'api-key' && auth.systemSecretsAny && auth.systemSecretsAny.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `systemSecretsAny is only valid for api-key auth (found type '${auth.type}')`,
      path: ['systemSecretsAny'],
    });
  }
  // github-app userOAuth=true requires extra secrets + tokenUrl
  if (auth.type === 'github-app' && auth.userOAuth) {
    if (!auth.tokenUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'github-app userOAuth=true requires tokenUrl',
        path: ['tokenUrl'],
      });
    }
    if (!auth.systemSecrets?.includes('GITHUB_APP_CLIENT_ID')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'github-app userOAuth=true requires GITHUB_APP_CLIENT_ID in systemSecrets',
        path: ['systemSecrets'],
      });
    }
    if (!auth.systemSecrets?.includes('GITHUB_APP_CLIENT_SECRET')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'github-app userOAuth=true requires GITHUB_APP_CLIENT_SECRET in systemSecrets',
        path: ['systemSecrets'],
      });
    }
    if (!auth.userSecrets?.includes('USER_ACCESS_TOKEN')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'github-app userOAuth=true requires USER_ACCESS_TOKEN in userSecrets',
        path: ['userSecrets'],
      });
    }
  }
  // github-app legacy (userOAuth=false): server-to-server — the MCA acts as
  // Teros[bot] on the installed repos, so the install callback must persist
  // INSTALLATION_ID for it.
  if (auth.type === 'github-app' && auth.userOAuth === false) {
    if (!auth.userSecrets?.includes('INSTALLATION_ID')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'github-app userOAuth=false (server-to-server) requires INSTALLATION_ID in userSecrets',
        path: ['userSecrets'],
      });
    }
  }
});
export type MCAAuth = z.infer<typeof MCAAuthSchema>;

// ============================================================================
// LAYERS
// ============================================================================

export const MCALayersSchema = z.object({
  /** Whether this MCA provides tools */
  tools: z.boolean(),
  /** Whether this MCA can receive/emit events */
  events: z.boolean().default(false),
  /** Whether this MCA has UI components */
  ui: z.boolean().default(false),
  /** Whether this MCA has custom permissions */
  permissions: z.boolean().default(false),
  /** Auth configuration (can be boolean false or full config) */
  auth: z.union([z.literal(false), MCAAuthSchema]),
  /** Whether this MCA is an agent (can create conversations) */
  agent: z.boolean().default(false),
  /** Whether this MCA may open MCA streams — live frames to a person, input back (spec MCS-REQ-1) */
  streams: z.boolean().default(false),
});
export type MCALayers = z.infer<typeof MCALayersSchema>;

// ============================================================================
// RUNTIME
// ============================================================================

export const MCATransportSchema = z.enum(['http', 'stdio']);
export type MCATransport = z.infer<typeof MCATransportSchema>;

export const MCAContainerModeSchema = z.enum(['shared', 'per-app']);
export type MCAContainerMode = z.infer<typeof MCAContainerModeSchema>;

export const MCARuntimeSchema = z.object({
  /** Transport type: 'http' for containers, 'stdio' for local processes */
  transport: MCATransportSchema,
  /** Container port (default: 3000) */
  port: z.number().int().min(1).max(65535).default(3000),
  /** Health check endpoint (default: '/health') */
  healthCheck: z.string().default('/health'),
  /**
   * Container mode for HTTP transport:
   * - 'shared': One container per MCA, shared across all users (default)
   * - 'per-app': One container per installed app instance (REQUIRED for user-specific credentials)
   */
  containerMode: MCAContainerModeSchema.default('shared'),
  /**
   * Custom Docker image for this MCA.
   * If not specified, uses the default 'teros/mca-runtime' image.
   * Example: 'teros/mca-runtime-playwright' for MCAs requiring browser support.
   */
  dockerImage: z.string().optional(),
  /**
   * System-level volume mounts added to the container at launch.
   * Use sparingly — only for trusted MCAs that need host access (e.g., Docker socket).
   */
  systemVolumes: z
    .array(
      z.object({
        hostPath: z.string(),
        containerPath: z.string(),
        readOnly: z.boolean().optional(),
      }),
    )
    .optional(),
  /**
   * Additional environment variables injected at container launch time.
   * Merged with the standard MCA environment variables.
   */
  systemEnvironment: z.record(z.string(), z.string()).optional(),
  /**
   * If true, a persistent directory is mounted into the container at /app-data.
   * The host path is {workspaceHostPath}/.apps/{app.name}/ — scoped per app instance.
   * Use for MCAs that need to persist state across container restarts (e.g. WhatsApp sessions).
   */
  appDataMount: z.boolean().optional(),
  /**
   * If true, the owner's workspace volume is bind-mounted read-write at
   * /workspace, giving the MCA full access to the user's workspace files.
   * Combine with appDataMount for app-private state (bash uses both).
   */
  workspaceMount: z.boolean().optional(),
  workspaceHideAppData: z.boolean().optional(),
  /**
   * Container resource limits (Docker: --cpus / --memory).
   * When omitted, the backend-wide defaults apply (MCA_CONTAINER_CPUS /
   * MCA_CONTAINER_MEMORY_MB env vars). Set only for MCAs that genuinely need
   * more headroom (e.g. playwright browsers, WAHA).
   */
  resources: z
    .object({
      cpus: z.number().positive().max(16).optional(),
      memoryMb: z.number().int().min(128).max(65536).optional(),
    })
    .optional(),
});
export type MCARuntime = z.infer<typeof MCARuntimeSchema>;

// ============================================================================
// MCA TYPE & CATEGORY
// ============================================================================

export const MCATypeSchema = z.enum([
  'integration', // External service integration (Gmail, Slack, etc.)
  'utility', // Utility tools (bash, filesystem, etc.)
  'system', // System/internal MCAs
  'ai', // AI-powered tools (Perplexity, etc.)
]);
export type MCAType = z.infer<typeof MCATypeSchema>;

export const MCACategorySchema = z.enum([
  'productivity',
  'communication',
  'development',
  'system',
  'ai',
  'data',
  'media',
  'design',
  'storage',
  'utility',
  'other',
  'google',
  'microsoft',
  'atlassian',
]);
export type MCACategory = z.infer<typeof MCACategorySchema>;

// ============================================================================
// MCA ID FORMAT
// ============================================================================

/**
 * MCA ID format: mca.<name> or mca.<vendor>.<name> or deeper nesting
 * Examples:
 * - mca.canva (single level)
 * - mca.teros.bash (vendor + name)
 * - mca.google.gmail (vendor + name)
 * - mca.teros.remote.exec (nested)
 */
export const MCA_ID_REGEX = /^mca\.[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

// ============================================================================
// FULL MANIFEST SCHEMA
// ============================================================================

/** One event topic an MCA declares it emits. */
export const MCAEventDeclarationSchema = z.object({
  /** Topic, namespaced by the app: `telegram.message.received`, `board.task_moved`. */
  topic: z
    .string()
    .regex(/^[a-z0-9]+(?:[._:][a-z0-9_]+)+$/, 'Topic must be namespaced, e.g. telegram.message.received'),
  /** What it means, for the UI and the agents. */
  description: z.string().max(300).optional(),
  /** Payload fields (name → JSON type or short description) usable in filters. */
  payload: z.record(z.string(), z.string()).optional(),
})
export type MCAEventDeclaration = z.infer<typeof MCAEventDeclarationSchema>

/**
 * Context prehook (Phase 2 — app context in the prompt): declares how this MCA
 * contributes environment context to the agents that have it installed.
 * The harness (model-service) owns the injection slot and the cache rules;
 * each app only declares WHAT it contributes, not where it goes.
 *
 * - `tool`: a tool of this MCA to execute before the first turn. The tool's
 *   output (truncated to `maxTokens`, heuristic 4 chars/token) is injected
 *   as a volatile `<environment>` contribution — recomputed per request, so
 *   it never poisons the cached prefix.
 * - `static`: a stable text contribution, injected into the cacheable
 *   prefix next to <app_instructions> (MUW-REQ-12's computed sibling).
 */
export const MCAContextPrehookSchema = z.object({
  /** Short label for the contribution header (e.g. 'Project tree'). */
  label: z.string().min(1).max(60),
  /** Tool of this MCA to execute (required for kind 'tool'). */
  tool: z.string().optional(),
  /** Static text to inject (required for kind 'static'). */
  text: z.string().max(4000).optional(),
  /** Arguments for the prehook tool call. */
  args: z.record(z.string(), z.unknown()).optional(),
  /** Token budget for the tool output (default 1500). */
  maxTokens: z.number().int().min(50).max(8000).optional(),
})
export type MCAContextPrehook = z.infer<typeof MCAContextPrehookSchema>

export const MCAManifestSchema = z.object({
  /** JSON Schema reference (optional, for editor support) */
  $schema: z.string().optional(),

  // --- Required fields ---

  /** Unique identifier (e.g., 'mca.canva', 'mca.google.gmail', 'mca.teros.bash') */
  id: z.string().regex(MCA_ID_REGEX, {
    message:
      'ID must start with mca. followed by lowercase segments (e.g., mca.canva, mca.google.gmail)',
  }),

  /** Display name */
  name: z.string().min(1, 'Name is required').max(50, 'Name too long (max 50 chars)'),

  /** Semantic version */
  version: z.string().regex(/^\d+\.\d+\.\d+$/, {
    message: 'Version must be semantic (e.g., 1.0.0)',
  }),

  /** Description of what the MCA does */
  description: z
    .string()
    .min(10, 'Description too short (min 10 chars)')
    .max(500, 'Description too long (max 500 chars)'),

  /** MCA type */
  type: MCATypeSchema,

  /** Icon filename (relative to MCA directory) or full URL */
  icon: z.string().min(1, 'Icon is required'),

  /** Category for grouping */
  category: MCACategorySchema,

  /** Entry point file relative to manifest */
  entrypoint: z.string().min(1, 'Entrypoint is required'),

  /** Author information */
  author: MCAAuthorSchema,

  /** Availability configuration */
  availability: MCAAvailabilitySchema,

  /**
   * Docker network beyond the workspace network.
   * `none` is the workspace network only. `internal` adds the platform
   * network. `egress` adds the isolated egress network. Required. There is
   * no default, so a forgotten field cannot grant internal or egress.
   *
   * @spec APPFLG-REQ-1
   */
  network: AppNetworkSchema,

  /** Layers configuration - what capabilities this MCA provides */
  layers: MCALayersSchema,

  // --- Optional fields ---

  /**
   * Hook the backend runs when an agent is granted this app.
   * Absent means no hook. An unknown name fails validation.
   *
   * @spec APPFLG-REQ-2
   */
  onGrant: AppGrantHookSchema.optional(),

  /**
   * When true, installing the app pins tool exposure to `direct` unless the
   * caller already set it. Absent means the install does not pin exposure.
   *
   * @spec APPFLG-REQ-3
   */
  installByDefault: z.boolean().optional(),

  /** Runtime configuration (required for HTTP transport MCAs) */
  runtime: MCARuntimeSchema.optional(),

  /** Search keywords */
  keywords: z.array(z.string()).optional(),

  /**
   * Events this MCA emits (through `context.backend.emitEvent` / the WS
   * `event` message). The catalog is what Automate and the agents' tools
   * offer when registering an event trigger: topic, what it means and the
   * payload fields that can be filtered on. Topics are namespaced by the
   * app (`<app>.<entity>.<verb>`) and stable: a payload change is a new topic.
   */
  events: z.array(MCAEventDeclarationSchema).optional(),

  /**
   * Backend domain actions this MCA may invoke through the WS bridge
   * (`domain_request` / `admin_request`): exact names or `<domain>.*`.
   * Platform-internal MCAs only. Anything not listed is refused.
   */
  backend: z
    .object({
      actions: z.array(z.string().regex(/^[a-z0-9-]+\.(\*|[a-z0-9-]+)$/, 'Use <domain>.<action> or <domain>.*')),
    })
    .optional(),

  /**
   * Context prehook (Phase 2): how this app contributes environment context
   * to the system prompt of agents that have it installed. Absent = the app
   * contributes no context (prompt unchanged). See MCAContextPrehookSchema.
   */
  contextPrehook: MCAContextPrehookSchema.optional(),

  /**
   * The app's own rules for the agents that have it (`<app_rules>` in their prompt).
   * What people write for an installation is separate and wins over it.
   * @spec MINS-REQ-1
   */
  agentInstructions: z.string().trim().min(1).max(4000).optional(),

  /**
   * Other catalog MCAs this MCA functionally depends on (e.g. Terminal needs
   * mca.teros.bash in the workspace to host its PTY sessions). Informational
   * today: the catalog sync propagates it and the install UI warns when a
   * dependency is not installed in the workspace. Auto-installation is a
   * product decision still pending (audit 2026-10-18, T-002).
   */
  dependencies: z.array(z.string().regex(MCA_ID_REGEX, 'Dependency must be a valid MCA ID')).optional(),

  /** Theme color (hex) */
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Color must be hex format (e.g., #FF5733)')
    .optional(),

  /** Logo/avatar image URL */
  image: z.string().url().optional(),

  /** Background/hero image URL */
  backgroundImage: z.string().url().optional(),

  // --- Catalog presentation (TER-524) — all optional, retro-compatible. Feed
  //     the pixel-perfect catalog detail view (docs/mcas/catalog-detail-*.html). ---

  /** Short one-liner shown under the name in the catalog detail hero (≤120 chars) */
  tagline: z.string().max(120).optional(),

  /** Screenshot / preview image URLs for the catalog detail */
  screenshots: z.array(z.string().url()).optional(),

  /** Release notes shown in the catalog detail changelog section */
  changelog: z
    .array(
      z.object({
        version: z.string(),
        date: z.string(),
        notes: z.string(),
      }),
    )
    .optional(),

  /** Verified/official publisher badge in the catalog */
  verified: z.boolean().optional(),

  /** Homepage / docs URL (falls back to author.url when omitted) */
  homepage: z.string().url().optional(),
});

// ============================================================================
// REFINED MANIFEST WITH CROSS-FIELD VALIDATION
// ============================================================================

export const MCAManifestRefinedSchema = MCAManifestSchema.superRefine((manifest, ctx) => {
  // Rule 1: HTTP transport MCAs must have runtime config
  if (!manifest.runtime) {
    // Default to HTTP if not specified, but require runtime config
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'runtime configuration is required',
      path: ['runtime'],
    });
    return; // Can't validate further without runtime
  }

  // Rule 2: MCAs with OAuth2 or API key auth MUST use per-app container mode
  const auth = manifest.layers.auth;
  if (auth !== false && auth.type !== 'none') {
    if (manifest.runtime.transport === 'http' && manifest.runtime.containerMode !== 'per-app') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `MCAs with ${auth.type} authentication MUST use containerMode: "per-app" to prevent credential leakage between users`,
        path: ['runtime', 'containerMode'],
      });
    }
  }

  // Rule 3: Multi-instance MCAs should use per-app mode
  if (
    manifest.availability.multi &&
    manifest.runtime.transport === 'http' &&
    manifest.runtime.containerMode !== 'per-app'
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'MCAs with multi: true should use containerMode: "per-app" to isolate instances',
      path: ['runtime', 'containerMode'],
    });
  }

  // Rule 4: System MCAs should be hidden or have explicit reason
  if (
    manifest.availability.system &&
    !manifest.availability.hidden &&
    manifest.availability.role === 'user'
  ) {
    // This is a warning, not an error - system MCAs visible to users might be intentional
    // But we could add a soft warning here
  }

  // Rule 5: Entrypoint must have valid extension
  const validExtensions = ['.ts', '.js', '.mjs'];
  const hasValidExtension = validExtensions.some((ext) => manifest.entrypoint.endsWith(ext));
  if (!hasValidExtension) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Entrypoint must end with ${validExtensions.join(', ')}`,
      path: ['entrypoint'],
    });
  }
});

export type MCAManifest = z.infer<typeof MCAManifestSchema>;

// ============================================================================
// VALIDATION HELPERS
// ============================================================================

export interface MCAValidationResult {
  valid: boolean;
  errors: MCAValidationError[];
  warnings: MCAValidationWarning[];
  manifest?: MCAManifest;
}

export interface MCAValidationError {
  path: string;
  message: string;
  code: string;
}

export interface MCAValidationWarning {
  path: string;
  message: string;
}

/**
 * Parse and validate an MCA manifest with full cross-field validation
 * @throws ZodError if validation fails
 */
export function parseMCAManifest(data: unknown): MCAManifest {
  return MCAManifestRefinedSchema.parse(data);
}

/**
 * Safely parse an MCA manifest, returning result object
 */
export function safeParseMCAManifest(data: unknown): z.ZodSafeParseResult<MCAManifest> {
  return MCAManifestRefinedSchema.safeParse(data);
}

/**
 * Type guard for MCA manifest
 */
export function isMCAManifest(data: unknown): data is MCAManifest {
  return MCAManifestRefinedSchema.safeParse(data).success;
}

/**
 * Validate manifest and return detailed results with errors and warnings
 */
export function validateMCAManifest(data: unknown): MCAValidationResult {
  const result = MCAManifestRefinedSchema.safeParse(data);
  const warnings: MCAValidationWarning[] = [];

  if (result.success) {
    // Check for warnings (non-blocking issues)
    const manifest = result.data;

    // Warning: System MCA visible to regular users
    if (
      manifest.availability.system &&
      !manifest.availability.hidden &&
      manifest.availability.role === 'user'
    ) {
      warnings.push({
        path: 'availability',
        message:
          'System MCA is visible to regular users. Consider setting hidden: true or role: admin',
      });
    }

    // Warning: No keywords
    if (!manifest.keywords || manifest.keywords.length === 0) {
      warnings.push({
        path: 'keywords',
        message: 'No keywords defined. Adding keywords improves discoverability',
      });
    }

    return {
      valid: true,
      errors: [],
      warnings,
      manifest: result.data,
    };
  }

  const errors: MCAValidationError[] = result.error.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
    code: issue.code,
  }));

  return { valid: false, errors, warnings };
}

/**
 * Format validation result for CLI output
 */
export function formatValidationResult(mcaId: string, result: MCAValidationResult): string {
  const lines: string[] = [];

  if (result.valid) {
    lines.push(`✅ ${mcaId}: Valid`);
    if (result.warnings.length > 0) {
      lines.push(`   ⚠️  ${result.warnings.length} warning(s):`);
      result.warnings.forEach((w) => {
        lines.push(`      - ${w.path}: ${w.message}`);
      });
    }
  } else {
    lines.push(`❌ ${mcaId}: Invalid`);
    lines.push(`   ${result.errors.length} error(s):`);
    result.errors.forEach((e) => {
      lines.push(`      - ${e.path}: ${e.message}`);
    });
  }

  return lines.join('\n');
}
