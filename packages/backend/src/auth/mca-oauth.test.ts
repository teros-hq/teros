/**
 * Unit tests for OAUTH_PROVIDERS — the registry of provider-specific OAuth
 * hooks. Covers both kinds (`url-based`, `token-inline`) and the three
 * extensibility hooks: `customizeAuthorizeParams`, `extraCredentials`,
 * `getUserInfo`.
 *
 * These tests exist because the registry replaced earlier
 * `if (provider === "slack")` branches scattered across the handler. The
 * shape contract is now the only thing keeping the discriminated flow
 * coherent — break it and any provider silently falls back.
 */

import { describe, expect, test } from 'bun:test';
import type { OAuthTokenResponse } from '@teros/core';
import { isCloudEdition } from '@teros/shared';
import { OAUTH_PROVIDERS, adminSetupMessage, missingUserSecretsMessage, sharedKeyMessage } from './mca-oauth';

describe('OAUTH_PROVIDERS registry', () => {
  test('all entries declare a kind discriminator', () => {
    for (const [name, cfg] of Object.entries(OAUTH_PROVIDERS)) {
      expect(cfg.kind, `provider ${name} missing kind`).toBeDefined();
      expect(['url-based', 'token-inline']).toContain(cfg.kind);
    }
  });

  test('url-based providers expose userInfoUrl and userInfoFields.email', () => {
    for (const [name, cfg] of Object.entries(OAUTH_PROVIDERS)) {
      if (cfg.kind !== 'url-based') continue;
      expect(cfg.userInfoUrl, `provider ${name} missing userInfoUrl`).toMatch(/^https:\/\//);
      expect(cfg.userInfoFields.email, `provider ${name} missing userInfoFields.email`).toBeTruthy();
    }
  });

  test('token-inline providers expose getUserInfo', () => {
    for (const [name, cfg] of Object.entries(OAUTH_PROVIDERS)) {
      if (cfg.kind !== 'token-inline') continue;
      expect(typeof cfg.getUserInfo, `provider ${name} missing getUserInfo`).toBe('function');
    }
  });
});

describe('OAUTH_PROVIDERS.slack', () => {
  const slack = OAUTH_PROVIDERS.slack;
  if (!slack || slack.kind !== 'token-inline') {
    throw new Error('test setup: slack provider must be token-inline');
  }

  describe('customizeAuthorizeParams', () => {
    test('moves scope → user_scope (Slack distinguishes bot vs user scopes)', () => {
      const params = new URLSearchParams({ scope: 'channels:read users:read.email' });
      slack.customizeAuthorizeParams?.(params);
      expect(params.get('scope')).toBeNull();
      expect(params.get('user_scope')).toBe('channels:read users:read.email');
    });

    test('partitions scopes into bot vs user — both kept', () => {
      const params = new URLSearchParams({
        scope:
          'channels:read incoming-webhook users:read commands files:read channels:manage',
      });
      slack.customizeAuthorizeParams?.(params);
      // Bot-only scopes go to `scope=`, user scopes go to `user_scope=`.
      expect(params.get('scope')).toBe(
        'incoming-webhook commands channels:manage',
      );
      expect(params.get('user_scope')).toBe('channels:read users:read files:read');
    });

    test('shared scopes (chat:write, remote_files:read/share) appear in BOTH buckets', () => {
      const params = new URLSearchParams({
        scope: 'chat:write channels:read remote_files:read remote_files:share remote_files:write',
      });
      slack.customizeAuthorizeParams?.(params);
      // chat:write + remote_files:read/share are Bot + User both; mandados en ambos.
      // remote_files:write es BOT_ONLY → solo bot.
      // channels:read es default (user) → solo user.
      expect(params.get('scope')).toBe(
        'chat:write remote_files:read remote_files:share remote_files:write',
      );
      expect(params.get('user_scope')).toBe(
        'chat:write channels:read remote_files:read remote_files:share',
      );
    });

    test('removes scope param when no bot-only scopes present', () => {
      const params = new URLSearchParams({
        scope: 'channels:read users:read files:read',
      });
      slack.customizeAuthorizeParams?.(params);
      expect(params.get('scope')).toBeNull();
      expect(params.get('user_scope')).toBe('channels:read users:read files:read');
    });

    test('preserves a fully user-only scope list verbatim', () => {
      const params = new URLSearchParams({
        scope: 'search:read.public users.profile:read im:history',
      });
      slack.customizeAuthorizeParams?.(params);
      expect(params.get('user_scope')).toBe(
        'search:read.public users.profile:read im:history',
      );
    });

    test('no-op when scope is absent', () => {
      const params = new URLSearchParams({ client_id: 'x', state: 's' });
      slack.customizeAuthorizeParams?.(params);
      expect(params.get('user_scope')).toBeNull();
      expect(params.get('client_id')).toBe('x');
    });
  });

  describe('extraCredentials', () => {
    test('persists DUAL tokens (user + bot) from token response', () => {
      const token = {
        access_token: 'xoxb-bot-token-here',
        token_type: 'bot',
        team: { id: 'T123', name: 'My Workspace' },
        authed_user: { id: 'U456', access_token: 'xoxp-user-token-here' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const extras = slack.extraCredentials?.(token);
      expect(extras).toEqual({
        TEAM_ID: 'T123',
        TEAM_NAME: 'My Workspace',
        USER_ID: 'U456',
        ACCESS_TOKEN: 'xoxp-user-token-here',
        BOT_ACCESS_TOKEN: 'xoxb-bot-token-here',
      });
    });

    test('ACCESS_TOKEN is user-scoped (authed_user.access_token) — not bot', () => {
      const token = {
        access_token: 'xoxb-bot',
        token_type: 'bot',
        team: { id: 'T1' },
        authed_user: { id: 'U1', access_token: 'xoxp-user' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const extras = slack.extraCredentials?.(token);
      expect(extras?.ACCESS_TOKEN).toBe('xoxp-user');
      expect(extras?.BOT_ACCESS_TOKEN).toBe('xoxb-bot');
    });

    test('omits BOT_ACCESS_TOKEN when install only granted user scopes', () => {
      // Slack returns access_token: "" or omits it when no bot scopes were requested
      const token = {
        access_token: '',
        token_type: 'user',
        team: { id: 'T1', name: 'Ws' },
        authed_user: { id: 'U1', access_token: 'xoxp-user' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const extras = slack.extraCredentials?.(token);
      expect(extras?.ACCESS_TOKEN).toBe('xoxp-user');
      expect(extras?.BOT_ACCESS_TOKEN).toBeUndefined();
    });

    test('omits ACCESS_TOKEN when authed_user has no access_token (bot-only install)', () => {
      const token = {
        access_token: 'xoxb-bot',
        token_type: 'bot',
        team: { id: 'T1', name: 'Ws' },
        authed_user: { id: 'U1' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const extras = slack.extraCredentials?.(token);
      expect(extras?.ACCESS_TOKEN).toBeUndefined();
      expect(extras?.BOT_ACCESS_TOKEN).toBe('xoxb-bot');
      expect(extras?.TEAM_ID).toBe('T1');
    });

    test('returns empty object when token has no team/authed_user', () => {
      const token = {
        access_token: 'x',
        token_type: 'bot',
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const extras = slack.extraCredentials?.(token);
      expect(extras).toEqual({});
    });
  });

  describe('getUserInfo', () => {
    test('returns email + real_name when users.info succeeds', async () => {
      const fakeHttp = {
        get: async () => ({
          ok: true,
          user: {
            name: 'antoniorom',
            profile: { email: 'alex@example.com', real_name: 'Alex Doe' },
          },
        }),
      } as unknown as Parameters<typeof slack.getUserInfo>[1];
      const token = {
        access_token: 'xoxb-bot',
        token_type: 'bot',
        team: { id: 'T1', name: 'Acme' },
        authed_user: { id: 'U1', access_token: 'xoxp-user' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const info = await slack.getUserInfo(token, fakeHttp);
      expect(info).toEqual({ email: 'alex@example.com', name: 'Alex Doe' });
    });

    test('falls back to team.name when users.info has no user id or token', async () => {
      const fakeHttp = {
        get: async () => {
          throw new Error('should not be called');
        },
      } as unknown as Parameters<typeof slack.getUserInfo>[1];
      const token = {
        access_token: 'xoxb-bot',
        token_type: 'bot',
        team: { id: 'T1', name: 'Acme' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const info = await slack.getUserInfo(token, fakeHttp);
      expect(info).toEqual({ name: 'Acme' });
    });

    test('falls back to team.name when users.info throws', async () => {
      const fakeHttp = {
        get: async () => {
          throw new Error('network down');
        },
      } as unknown as Parameters<typeof slack.getUserInfo>[1];
      const token = {
        access_token: 'xoxb-bot',
        token_type: 'bot',
        team: { id: 'T1', name: 'Acme' },
        authed_user: { id: 'U1', access_token: 'xoxp-user' },
      } as unknown as OAuthTokenResponse & Record<string, unknown>;
      const info = await slack.getUserInfo(token, fakeHttp);
      expect(info).toEqual({ name: 'Acme' });
    });
  });
});

describe('OAUTH_PROVIDERS.google (regression — url-based path still works)', () => {
  const google = OAUTH_PROVIDERS.google;
  if (!google || google.kind !== 'url-based') {
    throw new Error('test setup: google provider must be url-based');
  }

  test('declares email + name fields', () => {
    expect(google.userInfoFields.email).toBe('email');
    expect(google.userInfoFields.name).toBe('name');
  });

  test('requests refresh token (Google-style)', () => {
    expect(google.requestRefreshToken).toBe(true);
  });

  test('does not declare slack-style hooks', () => {
    expect(google.customizeAuthorizeParams).toBeUndefined();
    expect(google.extraCredentials).toBeUndefined();
  });
});

describe('OAUTH_PROVIDERS.microsoft (admin-consent friendly)', () => {
  const microsoft = OAUTH_PROVIDERS.microsoft;
  if (!microsoft || microsoft.kind !== 'url-based') {
    throw new Error('test setup: microsoft provider must be url-based');
  }

  test('declares email + name fields with UPN fallback', () => {
    expect(microsoft.userInfoFields.email).toBe('mail');
    expect(microsoft.userInfoFields.name).toBe('displayName');
    expect(microsoft.emailFallbackFields).toEqual(['userPrincipalName']);
  });

  test('does NOT request Google-style offline access (prompt=consent breaks admin consent)', () => {
    // Microsoft issues refresh tokens via the `offline_access` scope, already
    // present in every Microsoft MCA manifest. `requestRefreshToken: true`
    // would append `prompt=consent`, which forces an interactive user-consent
    // screen on every login and ignores org-wide admin consent — blocking
    // users in tenants where user consent is disabled.
    expect(microsoft.requestRefreshToken).toBe(false);
  });

  test('customizeAuthorizeParams forces prompt=select_account (account picker)', () => {
    const params = new URLSearchParams({
      client_id: 'cid',
      redirect_uri: 'https://example.com/callback',
      response_type: 'code',
      scope: 'openid profile email offline_access User.Read',
      state: 'state-123',
    });

    microsoft.customizeAuthorizeParams?.(params);

    // Single value, not appended twice
    expect(params.get('prompt')).toBe('select_account');
    expect(params.getAll('prompt')).toEqual(['select_account']);
  });

  test('customizeAuthorizeParams overwrites a pre-existing prompt value', () => {
    const params = new URLSearchParams({ prompt: 'consent' });

    microsoft.customizeAuthorizeParams?.(params);

    expect(params.getAll('prompt')).toEqual(['select_account']);
  });

  test('does not declare slack-style extraCredentials', () => {
    expect(microsoft.extraCredentials).toBeUndefined();
  });
});

describe('OAUTH_PROVIDERS.atlassian', () => {
  const atlassian = OAUTH_PROVIDERS.atlassian;
  if (!atlassian || atlassian.kind !== 'url-based') {
    throw new Error('test setup: atlassian provider must be url-based');
  }

  test('is url-based against api.atlassian.com/me', () => {
    expect(atlassian.userInfoUrl).toBe('https://api.atlassian.com/me');
    expect(atlassian.userInfoFields.email).toBe('email');
  });

  test('sets audience=api.atlassian.com (Atlassian rejects the authorize call without it)', () => {
    const params = new URLSearchParams({ client_id: 'cid', scope: 'read:jira-work' });

    atlassian.customizeAuthorizeParams?.(params);

    expect(params.get('audience')).toBe('api.atlassian.com');
    expect(params.getAll('audience')).toEqual(['api.atlassian.com']);
  });

  test('forces the consent screen so a reconnect re-grants scopes', () => {
    const params = new URLSearchParams();

    atlassian.customizeAuthorizeParams?.(params);

    expect(params.get('prompt')).toBe('consent');
    expect(params.getAll('prompt')).toEqual(['consent']);
  });

  test('overwrites a pre-existing prompt value instead of appending a duplicate', () => {
    const params = new URLSearchParams({ prompt: 'none' });

    atlassian.customizeAuthorizeParams?.(params);

    expect(params.getAll('prompt')).toEqual(['consent']);
  });

  test('does not request Google-style refresh params (offline_access is a scope here)', () => {
    expect(atlassian.requestRefreshToken).toBe(false);
  });

  test('does not use Basic auth for the token endpoint', () => {
    expect(atlassian.basicAuth).toBeUndefined();
  });
});

describe('OAUTH_PROVIDERS.bitbucket', () => {
  const bitbucket = OAUTH_PROVIDERS.bitbucket;
  if (!bitbucket || bitbucket.kind !== 'url-based') {
    throw new Error('test setup: bitbucket provider must be url-based');
  }

  test('is url-based against the API root /2.0/user (no Atlassian cloudId layer)', () => {
    expect(bitbucket.userInfoUrl).toBe('https://api.bitbucket.org/2.0/user');
  });

  test('authenticates the token endpoint with Basic auth', () => {
    expect(bitbucket.basicAuth).toBe(true);
  });

  test('does not send Google-style offline params (Bitbucket rejects unknown authorize params)', () => {
    expect(bitbucket.requestRefreshToken).toBe(false);
  });

  test('does not move the scope param (Bitbucket takes scopes from the consumer config)', () => {
    expect(bitbucket.customizeAuthorizeParams).toBeUndefined();
  });
});

describe('adminSetupMessage', () => {
  const mca = { name: 'Gmail', mcaId: 'mca.google.gmail' };

  test('self-hosted points to Setup, the cloud keeps the text of origin/dev', () => {
    const text = adminSetupMessage(mca, ['CLIENT_ID', 'CLIENT_SECRET']);
    if (isCloudEdition()) {
      expect(text).toBe('Requiere configuracion de admin: CLIENT_ID, CLIENT_SECRET');
    } else {
      expect(text).toContain('Setup');
      expect(text).toContain('CLIENT_ID, CLIENT_SECRET');
      expect(text).not.toContain('.secrets');
    }
  });
});

describe('statuses a person reads', () => {
  test('self-hosted wording is English, the cloud keeps its Spanish lines', () => {
    const a = sharedKeyMessage();
    const b = missingUserSecretsMessage(['API_KEY']);
    if (isCloudEdition()) {
      expect(a).toContain('credencial compartida');
      expect(b).toBe('Faltan secrets del usuario: API_KEY');
    } else {
      expect(a).toBe('Works with the key the admin saved. Add your own API key to use your own account.');
      expect(b).toBe('Missing keys for this app: API_KEY.');
    }
  });
});
