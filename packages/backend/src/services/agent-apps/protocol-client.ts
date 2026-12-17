/**
 * Agent Apps Adapter — Protocol Client
 *
 * Stateless HTTP client for the Agent Apps v2.0 protocol.
 * Handles message envelope creation, sending, and response parsing.
 *
 * ZERO external dependencies — uses only Node fetch API.
 */

import type { HostCapabilities, ProtocolMessage, Logger } from './types';
import { consoleLogger } from './types';

// ---------------------------------------------------------------------------
// Message ID generation
// ---------------------------------------------------------------------------

let counter = 0;

export function generateMessageId(): string {
  return `msg_${Date.now()}_${++counter}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createEnvelope(type: string, sessionId?: string): ProtocolMessage {
  return {
    id: generateMessageId(),
    type,
    timestamp: new Date().toISOString(),
    version: '2.0',
    ...(sessionId ? { sessionId } : {}),
  };
}

// ---------------------------------------------------------------------------
// Protocol Client
// ---------------------------------------------------------------------------

export interface SendOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Send a protocol message to a station and return the response.
 *
 * This is the ONLY function that touches the network. Every other module
 * in the adapter delegates here, making transport changes trivial.
 */
export async function send(
  stationUrl: string,
  message: ProtocolMessage,
  token?: string,
  options: SendOptions = {},
  logger: Logger = consoleLogger,
): Promise<ProtocolMessage> {
  const { timeoutMs = 30_000, signal: externalSignal } = options;

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), timeoutMs);

  // Compose signals: external abort OR timeout
  const combinedSignal = externalSignal
    ? composeAbortSignals(externalSignal, abortController.signal)
    : abortController.signal;

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const url = `${stationUrl.replace(/\/+$/, '')}/messages`;

    logger.debug('Sending protocol message', {
      url,
      type: message.type,
      id: message.id,
      sessionId: message.sessionId,
    });

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(message),
      signal: combinedSignal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      // A protocol error message answered with an HTTP error status (a Policy
      // refusal, an APPROVAL_REQUIRED) is the answer to the message, not a
      // transport failure (AASTN-REQ-7).
      const answered = protocolErrorMessage(body);
      if (answered) return answered;
      throw new ProtocolError(
        `Station responded ${response.status}`,
        response.status >= 500 ? 'CONNECTION_FAILED' : 'PROTOCOL_ERROR',
        { httpStatus: response.status, body },
      );
    }

    const result = (await response.json()) as ProtocolMessage;

    logger.debug('Received protocol response', {
      type: result.type,
      id: result.id,
      requestId: message.id,
    });

    return result;
  } catch (error: any) {
    if (error instanceof ProtocolError) throw error;

    if (error.name === 'AbortError') {
      throw new ProtocolError(
        `Request timed out after ${timeoutMs}ms`,
        'TIMEOUT',
        { timeoutMs, messageType: message.type },
      );
    }

    throw new ProtocolError(
      `Network error: ${error.message}`,
      'CONNECTION_FAILED',
      { originalError: error.message },
    );
  } finally {
    clearTimeout(timeout);
  }
}

// ---------------------------------------------------------------------------
// Protocol-level convenience methods
// ---------------------------------------------------------------------------

/**
 * The `initialize` handshake: the Host's identity and its Host Capabilities,
 * sent as given (no platformActions).
 *
 * @spec AAHOST-REQ-4
 */
export async function initialize(
  stationUrl: string,
  host: { name: string; version: string },
  capabilities: HostCapabilities,
  token?: string,
  options?: SendOptions,
  logger?: Logger,
): Promise<ProtocolMessage> {
  const msg: ProtocolMessage = {
    ...createEnvelope('initialize'),
    supportedVersions: ['2.0'],
    host,
    capabilities,
  };
  return send(stationUrl, msg, token, options, logger);
}

/** An App a Station serves, as its `GET /apps` catalog lists it. */
export interface StationApp {
  id: string;
  version: string;
  name?: string;
}

/**
 * The Apps a Station serves, from its `GET /apps` catalog. A Station that
 * serves several Apps (the Teros Station) lists them all; a single-App Station
 * with no catalog route answers `null`, and its App is the one `initialize`
 * names.
 *
 * @spec AAHOST-REQ-7
 */
export async function listStationApps(
  stationUrl: string,
  token?: string,
  options: SendOptions = {},
): Promise<StationApp[] | null> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const response = await fetch(`${stationUrl.replace(/\/+$/, '')}/apps`, {
    headers,
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ProtocolError(
      `Station responded ${response.status} to GET /apps`,
      response.status >= 500 ? 'CONNECTION_FAILED' : 'PROTOCOL_ERROR',
      { httpStatus: response.status },
    );
  }
  const body = (await response.json()) as { apps?: unknown };
  if (!Array.isArray(body.apps)) return null;
  return body.apps
    .filter((a): a is StationApp => typeof a?.id === 'string')
    .map((a) => ({ id: a.id, version: typeof a.version === 'string' ? a.version : '0.0.0', name: a.name }));
}

/**
 * GET a file the Station serves for one of its Apps: its manifest
 * (`manifest`) or a file of its `ui/` (`ui/<path>`, agentapps IFACE-REQ-28).
 * `null` when the Station has none.
 *
 * @spec AAUI-REQ-1
 */
export async function getStationAppFile(
  stationUrl: string,
  appId: string,
  path: string,
  token?: string,
  options: SendOptions = {},
): Promise<string | null> {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const url = `${stationUrl.replace(/\/+$/, '')}/apps/${encodeURIComponent(appId)}/${path}`;
  const response = await fetch(url, {
    headers,
    signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new ProtocolError(
      `Station responded ${response.status} to GET /apps/${appId}/${path}`,
      response.status >= 500 ? 'CONNECTION_FAILED' : 'PROTOCOL_ERROR',
      { httpStatus: response.status },
    );
  }
  return response.text();
}

/**
 * The id a Station gives itself (`GET /health`). Its Bindings are stored under it.
 *
 * @spec AASTN-REQ-15
 */
export async function getStationId(stationUrl: string, token = ''): Promise<string> {
  const res = await stationRequest(stationUrl, 'GET', '/health', token);
  const id = res.status === 200 ? res.body?.stationId : undefined;
  if (typeof id === 'string' && id !== '') return id;
  throw new ProtocolError(`Station did not state its id: ${res.status}`, 'PROTOCOL_ERROR', {
    httpStatus: res.status,
  });
}

/**
 * `session_open`. A delegating Host names the Principal the Session runs as:
 * Teros names the calling agent (AASTN-REQ-5, agentapps HOSTAPPR-REQ-2).
 *
 * @spec AASTN-REQ-5
 */
export async function sessionOpen(
  stationUrl: string,
  installationId: string,
  tenant: { userId: string; workspaceId?: string },
  token?: string,
  options?: SendOptions,
  logger?: Logger,
  principal?: { id: string },
  appId?: string,
): Promise<ProtocolMessage> {
  const msg: ProtocolMessage = {
    ...createEnvelope('session_open'),
    installationId,
    tenant,
    ...(principal ? { principal } : {}),
    // A Station that serves several Apps opens the Session for this one (AAHOST-REQ-7).
    ...(appId ? { appId } : {}),
  };
  return send(stationUrl, msg, token, options, logger);
}

export async function sessionClose(
  stationUrl: string,
  sessionId: string,
  reason: string,
  token?: string,
  options?: SendOptions,
  logger?: Logger,
): Promise<ProtocolMessage> {
  const msg: ProtocolMessage = {
    ...createEnvelope('session_close', sessionId),
    reason,
  };
  return send(stationUrl, msg, token, options, logger);
}

export async function listTools(
  stationUrl: string,
  sessionId: string,
  token?: string,
  options?: SendOptions,
  logger?: Logger,
): Promise<ProtocolMessage> {
  const msg = createEnvelope('list_tools', sessionId);
  return send(stationUrl, msg, token, options, logger);
}

/**
 * `tool_call`. A call the person approved carries the id of its Approval
 * (agentapps HOSTAPPR-REQ-8).
 *
 * @spec AASTN-REQ-7
 */
export async function callTool(
  stationUrl: string,
  sessionId: string,
  toolName: string,
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  token?: string,
  options?: SendOptions,
  logger?: Logger,
  approvalId?: string,
): Promise<ProtocolMessage> {
  const msg: ProtocolMessage = {
    ...createEnvelope('tool_call', sessionId),
    tool: toolName,
    arguments: args,
    context,
    ...(approvalId ? { approvalId } : {}),
  };
  return send(stationUrl, msg, token, options, logger);
}

export async function healthCheck(
  stationUrl: string,
  sessionId: string,
  token?: string,
  options?: SendOptions,
  logger?: Logger,
): Promise<ProtocolMessage> {
  const msg = createEnvelope('health_check', sessionId);
  return send(stationUrl, msg, token, options, logger);
}

export async function stationHealth(
  stationUrl: string,
  token?: string,
  verbose = false,
  options?: SendOptions,
  logger?: Logger,
): Promise<ProtocolMessage> {
  const msg: ProtocolMessage = {
    ...createEnvelope('controller_health'),
    verbose,
  };
  return send(stationUrl, msg, token, options, logger);
}

// ---------------------------------------------------------------------------
// Station HTTP operations: Approvals and Policies
// ---------------------------------------------------------------------------

/** One JSON request to a Station's HTTP API: its status and parsed body. */
async function stationRequest(
  stationUrl: string,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  path: string,
  token: string,
  body?: unknown,
  timeoutMs = 10_000,
): Promise<{ status: number; body: any }> {
  const url = `${stationUrl.replace(/\/+$/, '')}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: any) {
    throw new ProtocolError(`Network error: ${error.message}`, 'CONNECTION_FAILED', {
      originalError: error.message,
    });
  }
  const text = await response.text().catch(() => '');
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: response.status, body: parsed };
}

/**
 * Send the person's decision on a Host-answered Approval
 * (agentapps HOSTAPPR-REQ-7). `decided` is false when the Station no longer
 * has it pending: unknown, already decided or expired.
 *
 * @spec AASTN-REQ-7
 */
export async function decideApproval(
  stationUrl: string,
  approvalId: string,
  decision: 'approve' | 'deny',
  token: string,
): Promise<{ decided: boolean }> {
  const res = await stationRequest(stationUrl, 'POST', `/approvals/${encodeURIComponent(approvalId)}`, token, {
    decision,
  });
  if (res.status === 200) return { decided: true };
  if (res.status === 404) return { decided: false };
  throw new ProtocolError(`Station refused the decision on Approval ${approvalId}: ${res.status}`, 'PROTOCOL_ERROR', {
    httpStatus: res.status,
    body: res.body,
  });
}

/** A Rule of a Station Policy, on one Installation (agentapps HOSTAPPR-REQ-4). */
export interface StationRule {
  id: string;
  installation?: string;
  app?: string;
  tool: string;
  effect: 'allow' | 'ask' | 'deny';
  [key: string]: unknown;
}

/** A Principal's Policy in a Station. */
export interface StationPolicy {
  principalId: string;
  defaultEffect: 'allow' | 'ask' | 'deny';
  rules: StationRule[];
  [key: string]: unknown;
}

const policyPath = (principalId: string) => `/api/policies/${encodeURIComponent(principalId)}`;

function policyError(op: string, principalId: string, res: { status: number; body: any }): ProtocolError {
  return new ProtocolError(`Station refused to ${op} the Policy of ${principalId}: ${res.status}`, 'PROTOCOL_ERROR', {
    httpStatus: res.status,
    body: res.body,
  });
}

/**
 * A Principal's Policy, or null when it has none.
 *
 * @spec AASTN-REQ-6
 */
export async function getPolicy(stationUrl: string, principalId: string, token: string): Promise<StationPolicy | null> {
  const res = await stationRequest(stationUrl, 'GET', policyPath(principalId), token);
  if (res.status === 200) return res.body as StationPolicy;
  if (res.status === 404) return null;
  throw policyError('read', principalId, res);
}

/**
 * Write a Principal's Policy (created with exactly what is sent when new).
 *
 * @spec AASTN-REQ-6
 */
export async function putPolicy(
  stationUrl: string,
  principalId: string,
  policy: { rules: StationRule[]; defaultEffect?: StationPolicy['defaultEffect'] },
  token: string,
): Promise<StationPolicy> {
  const res = await stationRequest(stationUrl, 'PUT', policyPath(principalId), token, policy);
  if (res.status === 200) return res.body as StationPolicy;
  throw policyError('write', principalId, res);
}

/**
 * Delete a Principal's Policy. True when it existed.
 *
 * @spec AASTN-REQ-6
 */
export async function deletePolicy(stationUrl: string, principalId: string, token: string): Promise<boolean> {
  const res = await stationRequest(stationUrl, 'DELETE', policyPath(principalId), token);
  if (res.status === 200) return res.body?.removed === true;
  if (res.status === 404) return false;
  throw policyError('delete', principalId, res);
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The protocol error message an HTTP error body carries, if it is one. */
function protocolErrorMessage(body: string): ProtocolMessage | null {
  try {
    const parsed = JSON.parse(body) as ProtocolMessage;
    return parsed && parsed.type === 'error' && typeof parsed.error === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

const RETRYABLE_CODES = new Set([
  'TIMEOUT',
  'CONNECTION_FAILED',
  'APP_CRASHED',
  'RATE_LIMITED',
  'NOT_READY',
  'SPAWN_FAILED',
  'CONTROLLER_AT_CAPACITY',
]);

export class ProtocolError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ProtocolError';
  }

  get retryable(): boolean {
    return RETRYABLE_CODES.has(this.code);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function composeAbortSignals(a: AbortSignal, b: AbortSignal): AbortSignal {
  if (a.aborted) return a;
  if (b.aborted) return b;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  a.addEventListener('abort', onAbort, { once: true });
  b.addEventListener('abort', onAbort, { once: true });
  return controller.signal;
}
