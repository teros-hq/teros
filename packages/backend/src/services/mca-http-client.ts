/**
 * MCA HTTP Client
 *
 * Client for communicating with MCAs running as HTTP services.
 * Used by McaManager to call containerized MCAs.
 *
 * @see docs/RFC-001-mca-protocol.md
 */

import type {
  McaErrorResponse,
  McaExecutionContext,
  McaHealthStatusResponse,
  McaToolCallRequest,
  McaToolResultResponse,
  McaToolsListResponse,
} from '@teros/shared';
import { randomUUID } from 'crypto';
import { generateMessageId, hashToolArguments, MCA_PROTOCOL_VERSION, MCA_TOOL_CALL_MS, signRequest } from '@teros/shared';
import { HttpClient, HttpClientError } from '../lib/HttpClient';

// ============================================================================
// TYPES
// ============================================================================

export interface McaHttpClientConfig {
  /** Base URL of the MCA service (e.g., 'http://mca-bash:3000') */
  baseUrl: string;
  /** Request timeout in ms (default: 120000) */
  timeout?: number;
  /** Retry attempts for transient failures (default: 3) */
  maxRetries?: number;
  /**
   * Per-container HMAC secret used to sign backend→MCA requests
   * (incident-2026-08-14, Layer B). This is the request signing secret
   * injected into the container via MCA_REQUEST_SIGNING_SECRET — not the
   * callback token (MCAKEY-REQ-1). When provided,
   * every callTool request is signed with HMAC-SHA256 over
   * (userId, workspaceId, appId, toolCallId, tool, argsHash, signedAt)
   * — MCASIG-REQ-1.
   */
  signingSecret?: string;
}

export interface ToolCallOptions {
  /** Override timeout for this call */
  timeout?: number;
  /** When aborted, `callTool` rejects with `McaHttpError(499, 'ABORTED')`. */
  signal?: AbortSignal;
}

// ============================================================================
// HTTP CLIENT
// ============================================================================

const RETRY_MAX_DELAY_MS = 10_000;
const RETRY_BASE_DELAY_MS = 300;
const RETRY_STATUS_CODES = [503, 504, 429];

export class McaHttpClient {
  private config: Required<Omit<McaHttpClientConfig, 'signingSecret'>> & Pick<McaHttpClientConfig, 'signingSecret'>;
  private http: HttpClient;

  constructor(config: McaHttpClientConfig) {
    this.config = {
      baseUrl: config.baseUrl.replace(/\/$/, ''), // Remove trailing slash
      timeout: config.timeout ?? MCA_TOOL_CALL_MS,
      maxRetries: config.maxRetries ?? 3,
      signingSecret: config.signingSecret,
    };
    this.http = new HttpClient({
      baseUrl: this.config.baseUrl,
      timeout: this.config.timeout,
      maxRetries: this.config.maxRetries,
      retryMaxDelayMs: RETRY_MAX_DELAY_MS,
      retryStatusCodes: RETRY_STATUS_CODES,
      logging: false,
      logLabel: 'McaHttpClient',
    });
  }

  /**
   * Call a tool on the MCA
   */
  /** The longest one callTool can run: every attempt at its timeout plus the longest backoff between them. */
  callBudgetMs(): number {
    return this.config.timeout * (this.config.maxRetries + 1) + this.config.maxRetries * RETRY_MAX_DELAY_MS;
  }

  async callTool(
    tool: string,
    args: Record<string, unknown>,
    context: McaExecutionContext,
    options?: ToolCallOptions,
  ): Promise<McaToolResultResponse> {
    const requestId = generateMessageId();
    const timeout = options?.timeout ?? this.config.timeout;

    // Sign the request if a signing secret is configured (Layer B, MCASIG).
    // The signature binds the order itself: the tool, a hash of the exact
    // arguments sent, a fresh toolCallId and the signing time. The MCA
    // rejects a different tool or different arguments (signature mismatch),
    // a toolCallId it already accepted, and a signature outside its time
    // window. The toolCallId is generated per call — never reused from the
    // execution context, whose requestId is not guaranteed unique.
    // If no secret is configured (legacy/rollout), the request is sent
    // unsigned and the MCA container will accept or reject based on its
    // own MCA_REQUIRE_SIGNATURE setting.
    // @spec MCASIG-REQ-1
    const toolCallId = `tc_${randomUUID()}`;
    const sign = (): McaExecutionContext => {
      let signedContext = context;
      if (this.config.signingSecret && context.userId && context.appId) {
        const signedAt = Date.now();
        try {
          const signature = signRequest(
            {
              userId: context.userId,
              workspaceId: context.workspaceId || '',
              appId: context.appId,
              toolCallId,
              tool,
              argsHash: hashToolArguments(args),
              signedAt,
            },
            this.config.signingSecret,
          );
          signedContext = { ...context, toolCallId, signedAt, signature };
        } catch (signError) {
          // signRequest throws if any payload field is empty (fail-closed).
          // Log prominently — this means the request will be sent unsigned
          // and the MCA container will reject it if signature enforcement
          // is enabled (MCA_REQUIRE_SIGNATURE !== 'false').
          console.error(
            `[McaHttpClient] signRequest failed — request will be unsigned and likely rejected: ${(signError as Error).message} (tool=${tool}, appId=${context.appId}, userId=${context.userId}, workspaceId=${context.workspaceId ?? 'undefined'})`,
          );
        }
      } else if (this.config.signingSecret) {
        // Signing secret is configured but userId or appId is missing —
        // log prominently so the issue is visible in backend logs.
        console.warn(
          `[McaHttpClient] Cannot sign request — missing userId or appId (tool=${tool}, userId=${context.userId ?? 'undefined'}, appId=${context.appId ?? 'undefined'})`,
        );
      }
      return signedContext;
    };

    for (let attempt = 0; ; attempt++) {
      const request: McaToolCallRequest = {
        id: requestId,
        type: 'tool_call',
        timestamp: new Date().toISOString(),
        version: MCA_PROTOCOL_VERSION,
        tool,
        arguments: args,
        context: sign(),
      };
      try {
        return await this.httpRequest<McaToolResultResponse>('POST', '/tools/call', request, timeout, options?.signal, 0);
      } catch (error) {
        const retryable = error instanceof McaHttpError && RETRY_STATUS_CODES.includes(error.statusCode);
        if (!retryable || attempt >= this.config.maxRetries || options?.signal?.aborted) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt + Math.random() * 100, RETRY_MAX_DELAY_MS)));
      }
    }
  }

  /**
   * List available tools
   */
  async listTools(): Promise<McaToolsListResponse> {
    return this.get<McaToolsListResponse>('/tools/list');
  }

  /**
   * Check MCA health
   */
  async healthCheck(): Promise<McaHealthStatusResponse> {
    return this.get<McaHealthStatusResponse>('/health');
  }

  /**
   * Request graceful shutdown
   */
  async shutdown(): Promise<void> {
    await this.post('/shutdown', {});
  }

  /**
   * Check if MCA is reachable
   */
  async isReachable(): Promise<boolean> {
    try {
      const health = await this.healthCheck();
      return health.status === 'ready' || health.status === 'degraded';
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // HTTP HELPERS
  // ==========================================================================

  private async get<T>(path: string, timeout?: number, signal?: AbortSignal): Promise<T> {
    return this.httpRequest<T>('GET', path, undefined, timeout, signal);
  }

  private async post<T>(
    path: string,
    body: unknown,
    timeout?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.httpRequest<T>('POST', path, body, timeout, signal);
  }

  /**
   * Delegates to the centralised HttpClient and maps generic HttpClientErrors
   * to MCA-specific McaHttpErrors so callers keep the same error contract.
   */
  private async httpRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    timeout?: number,
    signal?: AbortSignal,
    maxRetries?: number,
  ): Promise<T> {
    try {
      if (method === 'GET') {
        return await this.http.get<T>(path, { timeout, signal, maxRetries });
      }
      return await this.http.post<T>(path, body, { timeout, signal, maxRetries });
    } catch (error: unknown) {
      if (error instanceof HttpClientError) {
        // Attempt to parse MCA error envelope from the raw body
        let errorData: McaErrorResponse | undefined;
        if (error.body) {
          try {
            errorData = JSON.parse(error.body);
          } catch {
            // Not JSON — ignore
          }
        }
        throw new McaHttpError(
          error.statusCode,
          errorData?.error?.code || error.code,
          errorData?.error?.message || error.message,
          errorData,
        );
      }
      // Caller-abort wins over any low-level fetch error.
      if (signal?.aborted) {
        throw new McaHttpError(499, 'ABORTED', `Request aborted by caller`);
      }
      // Native fetch AbortError without HttpClientError wrapper = timeout.
      if (error instanceof Error && error.name === 'AbortError') {
        throw new McaHttpError(504, 'TIMEOUT', `Request timeout: ${error.message}`);
      }
      throw new McaHttpError(500, 'UNKNOWN_ERROR', String(error));
    }
  }

  // ==========================================================================
  // GETTERS
  // ==========================================================================

  get baseUrl(): string {
    return this.config.baseUrl;
  }
}

// ============================================================================
// ERROR CLASS
// ============================================================================

export class McaHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly response?: McaErrorResponse,
  ) {
    super(message);
    this.name = 'McaHttpError';
  }

  get isRetryable(): boolean {
    return [503, 504, 429].includes(this.statusCode);
  }
}

// ============================================================================
// FACTORY
// ============================================================================

/**
 * Create an HTTP client for an MCA service
 */
export function createMcaHttpClient(
  baseUrl: string,
  options?: Partial<McaHttpClientConfig>,
): McaHttpClient {
  return new McaHttpClient({
    baseUrl,
    ...options,
  });
}
