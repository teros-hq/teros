/**
 * Provider OAuth HTTP routes.
 *
 * The Claude subscription flow (PCRED-REQ-4) and the ChatGPT Codex flow
 * (PCRED-REQ-7) answer 410 so an old client gets the reason.
 *
 * @spec PCRED-REQ-4
 * @spec PCRED-REQ-7
 */

import type { IncomingMessage, ServerResponse } from 'http';
import { ANTHROPIC_OAUTH_REMOVED_MESSAGE, OPENAI_CODEX_OAUTH_REMOVED_MESSAGE } from '@teros/shared';

export interface ProviderOAuthRoutesConfig {
  db?: unknown;
  providerService?: unknown;
  sessionManager?: unknown;
}

const REMOVED_PATHS = new Map<string, string>([
  ['/api/providers/oauth/anthropic/start', ANTHROPIC_OAUTH_REMOVED_MESSAGE],
  ['/api/providers/oauth/anthropic/callback', ANTHROPIC_OAUTH_REMOVED_MESSAGE],
  ['/api/providers/oauth/codex/start', OPENAI_CODEX_OAUTH_REMOVED_MESSAGE],
  ['/api/providers/oauth/codex/callback', OPENAI_CODEX_OAUTH_REMOVED_MESSAGE],
]);

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

/** @spec PCRED-REQ-4 @spec PCRED-REQ-7 */
export function createProviderOAuthRoutes(_config: ProviderOAuthRoutesConfig) {
  return async function providerOAuthRoutes(
    _req: IncomingMessage,
    res: ServerResponse,
    url: string,
  ): Promise<boolean> {
    const path = url.split('?')[0];
    const message = REMOVED_PATHS.get(path);
    if (!message) return false;
    sendJson(res, 410, { error: message });
    return true;
  };
}
