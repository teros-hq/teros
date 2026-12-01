import { HealthCheckBuilder, type ToolConfig } from '@teros/mca-sdk';
import { postizFetch } from '../lib/postiz-client';
import { PostizError } from '../lib/errors';

const VERSION = '1.0.0';

export const healthCheck: ToolConfig = {
  description: 'Internal health check. Verifies the Postiz API key presence and connectivity.',
  parameters: { type: 'object', properties: {} },
  annotations: {
    version: VERSION,
    stability: 'stable',
    readOnlyHint: true,
    openWorldHint: true,
  },
  handler: async (_args, context) => {
    let userSecrets: Record<string, string> | null = null;
    try {
      userSecrets = await context.getUserSecrets();
    } catch {
      userSecrets = null;
    }

    const builder = new HealthCheckBuilder({ user: userSecrets ?? undefined })
      .setVersion(VERSION)
      .setUptime(Math.floor(process.uptime()));

    const pick = (...names: string[]) => {
      for (const name of names) {
        const value = userSecrets?.[name];
        if (typeof value === 'string' && value.trim() !== '') return value.trim();
      }
      return undefined;
    };
    const apiKey = pick('POSTIZ_API_KEY', 'postiz_api_key');
    const baseUrl = pick('POSTIZ_BASE_URL', 'postiz_base_url') ?? 'https://api.postiz.com';

    if (!apiKey) {
      builder.addIssue('AUTH_REQUIRED', 'No POSTIZ_API_KEY configured', {
        type: 'user_action',
        description:
          "Add POSTIZ_API_KEY in this app's user secrets (Postiz → Settings → API). POSTIZ_BASE_URL is optional (default: Postiz cloud).",
      });
      return builder.build();
    }

    try {
      // /is-connected validates the key without touching anything.
      await postizFetch('/public/v1/is-connected', {
        config: { apiKey, baseUrl: baseUrl.replace(/\/+$/, '') },
        timeoutMs: 8000,
        maxRetries: 0,
        signal: context.signal,
      });
    } catch (err) {
      if (err instanceof PostizError) {
        if (err.code === 'AUTH_INVALID') {
          builder.addIssue('AUTH_INVALID', 'Postiz API key is invalid', {
            type: 'user_action',
            description:
              'Replace POSTIZ_API_KEY in user secrets with a valid key (Postiz → Settings → API).',
          });
        } else if (err.code === 'RATE_LIMITED') {
          builder.addIssue('RATE_LIMITED', 'Postiz rate limit reached', {
            type: 'auto_retry',
            description: 'Postiz is rate-limiting requests; it will resolve shortly.',
          });
        } else {
          builder.addIssue('DEPENDENCY_UNAVAILABLE', err.upstreamMessage, {
            type: 'auto_retry',
            description: 'Postiz API is temporarily unreachable; retry later.',
          });
        }
      } else {
        builder.addIssue(
          'DEPENDENCY_UNAVAILABLE',
          err instanceof Error ? err.message : 'Postiz API unreachable',
          {
            type: 'auto_retry',
            description: 'Network error reaching the Postiz API; retry later.',
          },
        );
      }
    }

    return builder.build();
  },
};
