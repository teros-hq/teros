import { describe, expect, it } from 'bun:test';
import { isCloudEdition } from '@teros/shared';
import { McaOAuth } from '../../auth/mca-oauth';
import type { McpCatalogEntry } from '../../types/database';

const PERPLEXITY = {
  mcaId: 'mca.perplexity',
  name: 'Perplexity AI',
  description: '',
  execution: { command: 'bun', args: [] },
  availability: { enabled: true, multi: false, system: false, hidden: false, role: 'user' },
  systemSecrets: ['APIKEY'],
  userSecrets: [],
  auth: { type: 'apikey' },
} as unknown as McpCatalogEntry;

function makeOAuth(secret: Record<string, string> | undefined): McaOAuth {
  const db = { collection: () => ({ findOne: async () => null }) };
  return new McaOAuth(db as any, { get: async () => null } as any, { mca: () => secret } as any, db.collection() as any);
}

describe('getAuthStatus for an app that only needs a shared key (self-hosted)', () => {
  it.if(!isCloudEdition())('says needs_system_setup while the key is missing, so the app card agrees with the tool gate', async () => {
    const result = await makeOAuth(undefined).getAuthStatus('u1', 'app_1', PERPLEXITY);
    expect(result.status).toBe('needs_system_setup');
    expect(result.message).toContain('APIKEY');
  });

  it('stays not_required once the key is set', async () => {
    const result = await makeOAuth({ APIKEY: 'k' }).getAuthStatus('u1', 'app_1', PERPLEXITY);
    expect(result.status).toBe('not_required');
  });
});
