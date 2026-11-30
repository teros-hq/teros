import { HealthCheckBuilder } from '@teros/mca-sdk';
import { validateCredentials } from '../lib/index.js';
import type { ToolConfig } from '@teros/mca-sdk';

export const healthCheck: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Internal health check tool. Verifies the Splitwise API key and connectivity with a get_current_user call.',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => {
    const builder = new HealthCheckBuilder().setVersion('1.0.0');
    const userSecrets = await context.getUserSecrets();

    if (!userSecrets.SPLITWISE_API_KEY) {
      builder.addIssue('AUTH_REQUIRED', 'Splitwise API key not configured', {
        type: 'user_action',
        description: 'Set your Splitwise API key (https://secure.splitwise.com/apps) in the app settings.',
      });
      return builder.build();
    }

    try {
      await validateCredentials(context);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('(401)')) {
        builder.addIssue('AUTH_INVALID', 'Splitwise API key is invalid or revoked', {
          type: 'user_action',
          description: 'Generate a new key at https://secure.splitwise.com/apps and update it in the app settings.',
        });
      } else {
        builder.addIssue('DEPENDENCY_UNAVAILABLE', msg, {
          type: 'auto_retry',
          description: 'Splitwise API unavailable or rate limited.',
        });
      }
    }
    return builder.build();
  },
};
