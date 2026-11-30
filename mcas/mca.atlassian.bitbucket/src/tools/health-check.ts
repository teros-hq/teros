import { HealthCheckBuilder } from '@teros/mca-sdk';
import type { ToolConfig } from '@teros/mca-sdk';
import { BitbucketApiError, MISSING_TOKEN_MESSAGE, bitbucketRequest, getSecrets } from '../lib/index.js';

const RECONNECT = {
  type: 'user_action' as const,
  description: 'Connect (or reconnect) your Bitbucket account in the app settings and approve the requested access.',
};

/** States (message starts with the state name): OK, AUTH_REQUIRED (no token), AUTH_INVALID (401). */
export const healthCheck: ToolConfig = {
  annotations: { readOnlyHint: true },
  description: 'Internal health check tool. Verifies the Bitbucket token with GET /user. Reports AUTH_REQUIRED, AUTH_INVALID or OK.',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => {
    const builder = new HealthCheckBuilder().setVersion('1.0.0');
    const secrets = await getSecrets(context);
    if (!secrets.ACCESS_TOKEN) {
      builder.addIssue('AUTH_REQUIRED', MISSING_TOKEN_MESSAGE, RECONNECT);
      return builder.build();
    }
    try {
      await bitbucketRequest(context, '/user');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof BitbucketApiError && error.status === 401) {
        builder.addIssue('AUTH_INVALID', `AUTH_INVALID: ${msg}`, RECONNECT);
      } else if (error instanceof BitbucketApiError && error.status === 429) {
        builder.addIssue('RATE_LIMITED', msg, { type: 'auto_retry', description: 'Bitbucket rate limit reached; retry after the indicated delay.' });
      } else {
        builder.addIssue('DEPENDENCY_UNAVAILABLE', msg, { type: 'auto_retry', description: 'Bitbucket API unavailable or returned an unexpected error.' });
      }
    }
    return builder.build();
  },
};
