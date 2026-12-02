/**
 * MCA Authentication Types
 *
 * Types for MCA credential management and authentication status.
 */

/**
 * App credential configuration status
 */
export type AppCredentialStatus =
  | 'ready' // All credentials configured and valid
  | 'needs_system_setup' // systemSecrets are not configured yet (requires admin)
  | 'needs_user_auth' // The user authentication is missing
  | 'expired' // Expired OAuth token
  | 'error' // Error while validating credentials
  | 'not_required'; // The MCA requires no credentials

/**
 * Authentication type the MCA requires
 */
export type McaAuthType = 'oauth2' | 'apikey' | 'none' | 'github-app' | 'agent';

/**
 * Info for `github-app` auth (server-to-server). The user installs
 * the Teros App in their repos and GitHub redirects to the Setup URL with
 * `installation_id`. Identity: `Teros[bot]`.
 */
export interface GitHubAppInfo {
  /** Whether there is an active installation for this user+app. */
  installed: boolean;
  /** Public slug of the App (`https://github.com/apps/<slug>`). */
  appSlug: string;
  /** Installation ID (when connected). */
  installationId?: string;
  /** Account where it is installed (user/org login). */
  account?: string;
  /** Number of repos reachable through the installation. */
  repositoryCount?: number;
  /** Management URL on github.com (revoke / change repos / change permissions). */
  manageUrl?: string;
  installUrl?: string;
  installations?: GitHubInstallationSummary[];
  savedBranches?: GitHubSavedBranch[];
}

export interface GitHubSavedBranch {
  repo: string;
  branch: string;
  savedAt: string;
  url: string;
}

export interface GitHubInstallationSummary {
  id: string;
  account: string;
  accountType?: string;
  manageUrl?: string;
  suspended?: boolean;
  pendingPermissions?: string[];
}

/**
 * Configuration field for an API key
 */
export interface ApiKeyField {
  /** Internal field name (e.g., "APIKEY") */
  name: string;
  /** Label to show in the UI (e.g., "API Key") */
  label: string;
  /** Input type */
  type: 'text' | 'password';
  /** Whether it is required */
  required: boolean;
  /** Optional placeholder */
  placeholder?: string;
  /** Hint/ayuda opcional */
  hint?: string;
  /** Current value of the field (only in OAuth extraFields, populated from credentials) */
  value?: string;
  /**
   * Whether the user already has this secret set (apikey fields only). Never
   * exposes the value — presence only — so that the UI (in-chat widget,
   * config panel) shows "seteada / vacía" per variable.
   */
  isSet?: boolean;
}

/**
 * Informacion de autenticacion OAuth
 */
export interface OAuthInfo {
  /** Proveedor OAuth (e.g., 'google', 'github') */
  provider: string;
  /** Whether there is a connected account */
  connected: boolean;
  /** Email/cuenta conectada (si connected) */
  email?: string;
  /**
   * Provider login/handle when applicable (e.g. GitHub `login`,
   * Notion `name`). For `github-app` with userOAuth, showing
   * `@${userLogin}` in the UI is preferred over the email.
   */
  userLogin?: string;
  /** Token expiry date (ISO string) */
  expiresAt?: string;
  /** Authorized scopes */
  scopes?: string[];
  /**
   * Extra fields the user can configure in OAuth apps.
   * They allow adding extra configuration (e.g., TEAM_ID in Figma)
   * without breaking the OAuth flow.
   */
  extraFields?: ApiKeyField[];
}

/**
 * API key authentication info
 */
export interface ApiKeyInfo {
  /** Whether credentials are configured */
  configured: boolean;
  /** Fields required to configure it */
  fields: ApiKeyField[];
}

/**
 * Complete authentication info of an installed app
 */
export interface AppAuthInfo {
  /** Current credential status */
  status: AppCredentialStatus;
  /** Required authentication type */
  authType: McaAuthType;
  /** OAuth-specific info */
  oauth?: OAuthInfo;
  /** API-key-specific info */
  apikey?: ApiKeyInfo;
  /** GitHub App-specific info (server-to-server install). */
  githubApp?: GitHubAppInfo;
  /** Human-readable message for the UI */
  message?: string;
  /** Error details (if status is 'error') */
  error?: string;
}

/**
 * OAuth configuration in the manifest of an MCA
 */
export interface McaOAuthConfig {
  /** Auth type (always 'oauth2' for OAuth) */
  type: 'oauth2';
  /** Known provider (simplifies config) */
  provider?: string;
  /** Authorization URL */
  authorizeUrl: string;
  /** URL to exchange the code for tokens */
  tokenUrl: string;
  /** Required scopes */
  scopes: string[];
  /** Whether it uses PKCE */
  pkce: boolean;
}

/**
 * OAuth state stored during the flow
 */
export interface McaOAuthState {
  /** App ID */
  appId: string;
  /** User ID */
  userId: string;
  /** MCA ID */
  mcaId: string;
  /** OAuth provider */
  provider: string;
  /** Token CSRF */
  state: string;
  /** Fecha de expiracion */
  expiresAt: Date;
  /** Creation date */
  createdAt: Date;
}

/**
 * OAuth token exchange response
 */
export interface OAuthTokenResponse {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

/**
 * Stored user credentials (post-OAuth or API key)
 */
export interface UserCredentials {
  /** Token de acceso (OAuth) */
  ACCESS_TOKEN?: string;
  /** Token de refresh (OAuth) */
  REFRESH_TOKEN?: string;
  /** Email de la cuenta (OAuth) */
  EMAIL?: string;
  /** Expiry date (ISO string) */
  EXPIRY_DATE?: string;
  /** API key (for apikey-type auth) */
  APIKEY?: string;
  /** Additional dynamic fields */
  [key: string]: string | undefined;
}
