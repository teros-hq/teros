import { describe, expect, it } from 'bun:test';
import { isProviderTypeAllowedInEdition, SELF_HOSTED_ONLY_PROVIDER_TYPES } from './edition';
import {
  isProviderTypeId,
  PROVIDER_TYPE_IDS,
  PROVIDER_TYPES_WITHOUT_STORED_SECRET,
  providerRequiresStoredSecret,
  providerTypesOfferedInEdition,
} from './provider-types';

describe('provider type ids', () => {
  it('[PREG-AC-1] accepts the listed ids and nothing else', () => {
    expect(isProviderTypeId('anthropic')).toBe(true);
    expect(isProviderTypeId('nan-builders')).toBe(true);
    expect(isProviderTypeId('openai-codex-oauth')).toBe(false);
    expect(isProviderTypeId('groq')).toBe(false);
    expect(isProviderTypeId('anthropic-oauth')).toBe(false);
    expect(isProviderTypeId(null)).toBe(false);
  });

  it('[PREG-AC-4] cloud offers teros and not local ollama; self-hosted is the reverse', () => {
    const cloud = providerTypesOfferedInEdition('cloud');
    const selfHosted = providerTypesOfferedInEdition('self-hosted');
    expect(cloud).toContain('teros');
    expect(cloud).not.toContain('ollama');
    expect(cloud).toContain('ollama-cloud');
    expect(selfHosted).toContain('ollama');
    expect(selfHosted).not.toContain('teros');
    expect(selfHosted).toContain('anthropic');
    expect([...SELF_HOSTED_ONLY_PROVIDER_TYPES]).toEqual(['ollama']);
    expect(isProviderTypeAllowedInEdition('teros')).toBe(true);
    expect(isProviderTypeAllowedInEdition('ollama-cloud')).toBe(true);
  });

  it('[PREG-AC-4] a stored secret is optional only for ollama, openai-compatible, and teros', () => {
    expect([...PROVIDER_TYPES_WITHOUT_STORED_SECRET]).toEqual(['ollama', 'openai-compatible', 'teros']);
    for (const id of PROVIDER_TYPE_IDS) {
      expect(providerRequiresStoredSecret(id)).toBe(
        !(PROVIDER_TYPES_WITHOUT_STORED_SECRET as readonly string[]).includes(id),
      );
    }
  });
});
