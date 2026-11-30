import { HealthCheckBuilder } from '@teros/mca-sdk';
import type { ToolConfig } from '@teros/mca-sdk';
import { ConfluenceApiError, MISSING_TOKEN_MESSAGE, confluenceRequest, listAccessibleSites, selectSite } from '../lib/index.js';
import type { ConfluenceSecrets } from '../lib/index.js';

const RECONNECT = {
  type: 'user_action' as const,
  description: 'Connect (or reconnect) your Atlassian account in the app settings and approve the requested access.',
};

/**
 * Explicit states (the message always starts with the state name):
 *   OK            — no issues reported
 *   AUTH_REQUIRED — no token: account not connected
 *   AUTH_INVALID  — Atlassian answered 401 (token revoked/expired/scope mismatch)
 *   NO_SITES      — token valid but no accessible Confluence site (reported as USER_CONFIG_MISSING:
 *                   the shared issue-code enum has no NO_SITES member)
 */
export const healthCheck: ToolConfig = {
  annotations: { readOnlyHint: true },
  description:
    'Internal health check tool. Verifies the Atlassian token, lists the accessible Confluence sites and calls GET /wiki/rest/api/user/current. Reports AUTH_REQUIRED, AUTH_INVALID, NO_SITES or OK.',
  parameters: { type: 'object', properties: {} },
  handler: async (_args, context) => {
    const builder = new HealthCheckBuilder().setVersion('1.0.0');
    const secrets = (await context.getUserSecrets()) as ConfluenceSecrets;

    if (!secrets.ACCESS_TOKEN) {
      builder.addIssue('AUTH_REQUIRED', MISSING_TOKEN_MESSAGE, RECONNECT);
      return builder.build();
    }

    try {
      const sites = await listAccessibleSites(secrets.ACCESS_TOKEN);
      if (sites.length === 0) {
        builder.addIssue(
          'USER_CONFIG_MISSING',
          'NO_SITES: the Atlassian account is connected but no Confluence site is accessible to this app.',
          { type: 'user_action', description: 'Reconnect and approve a Confluence site on the Atlassian consent screen, or ask a site admin for Confluence access.' },
        );
        return builder.build();
      }
      // Pinned site (if any) must be reachable; otherwise probe the first site — health never guesses for tool calls.
      const probe = secrets.CONFLUENCE_SITE ? selectSite(sites, undefined, secrets.CONFLUENCE_SITE) : sites[0];
      await confluenceRequest(context, '/user/current', { api: 'v1', site: probe.id });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (error instanceof ConfluenceApiError && error.status === 401) {
        builder.addIssue('AUTH_INVALID', `AUTH_INVALID: ${msg}`, RECONNECT);
      } else if (error instanceof ConfluenceApiError && error.status === 429) {
        builder.addIssue('RATE_LIMITED', msg, { type: 'auto_retry', description: 'Atlassian rate limit reached; retry after the indicated delay.' });
      } else if (msg.includes('is not accessible with this connection')) {
        builder.addIssue('CONFIG_INVALID', msg, { type: 'user_action', description: 'Fix or clear the pinned CONFLUENCE_SITE value in the app settings.' });
      } else {
        builder.addIssue('DEPENDENCY_UNAVAILABLE', msg, { type: 'auto_retry', description: 'Atlassian API unavailable or returned an unexpected error.' });
      }
    }
    return builder.build();
  },
};
