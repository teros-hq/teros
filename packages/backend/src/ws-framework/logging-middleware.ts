/**
 * Logging Middleware — Logs every request/response through the WsRouter
 *
 * Captures: userId, sessionId, action, inputBytes, outputBytes, durationMs, status, errorCode
 * Writes structured NDJSON to logs/ws-YYYY-MM-DD.ndjson via WsLogger.
 */

import type { WsMiddleware } from '@teros/shared';
import { getWsLogger, jsonBytes } from '../lib/ws-logger';

/**
 * Best-effort extraction of the caller-supplied identifier from a request
 * payload, so error logs name the object that caused the failure.
 *
 * Deliberately narrow: only scalar values are echoed (never nested objects),
 * and the value is truncated, because this ends up in the log line and must
 * stay one short line per error.
 */
function pickRefId(data: unknown): { field: string; value: string } | null {
  if (!data || typeof data !== 'object') return null;

  for (const field of ['channelId', 'agentId', 'workspaceId', 'appId', 'taskId', 'sessionId']) {
    const value = (data as Record<string, unknown>)[field];
    if (typeof value === 'string' && value.length > 0) {
      return { field, value: value.slice(0, 64) };
    }
  }

  return null;
}

export const loggingMiddleware: WsMiddleware = async (ctx, action, data, next) => {
  const start = Date.now();
  const inputBytes = jsonBytes(data);
  const logger = getWsLogger();

  try {
    const result = await next();
    const durationMs = Date.now() - start;
    const outputBytes = jsonBytes(result);

    logger.write({
      ts: new Date().toISOString(),
      ip: ctx.ip,
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      action,
      inputBytes,
      outputBytes,
      durationMs,
      status: 'ok',
    });

    console.log(`✅ [WsRouter] ${action} | user=${ctx.userId} | ${durationMs}ms | in=${inputBytes}B out=${outputBytes}B`);
    return result;
  } catch (error) {
    const durationMs = Date.now() - start;
    const errorMsg = error instanceof Error ? error.message : 'Unknown error';
    const errorCode = (error as any)?.code ?? 'INTERNAL_ERROR';

    // Echo the identifier the caller sent, when there is one. Without it a
    // flood of `channel.get | UNAUTHORIZED` is untraceable: you cannot tell
    // WHICH channel is being requested, and therefore cannot fix the caller.
    const refId = pickRefId(data);
    const refSuffix = refId ? ` | ${refId.field}=${refId.value}` : '';

    logger.write({
      ts: new Date().toISOString(),
      ip: ctx.ip,
      userId: ctx.userId,
      sessionId: ctx.sessionId,
      action,
      inputBytes,
      outputBytes: 0,
      durationMs,
      status: 'error',
      errorCode,
      errorMsg: errorMsg.slice(0, 200),
      ...(refId ? { refField: refId.field, refId: refId.value } : {}),
    });

    console.error(
      `❌ [WsRouter] ${action}${refSuffix} | user=${ctx.userId} | ${durationMs}ms | ${errorCode}: ${errorMsg}`,
    );
    throw error;
  }
};
