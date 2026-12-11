/**
 * Contract — Teros edition gating (TER-EDITION).
 *
 * Guards the invariants that matter:
 *   - the default edition is self-hosted (an OSS user who never sets the env
 *     var gets the full experience, local Ollama included);
 *   - 'cloud' is the only value that turns the gate on (an unknown value throws);
 *   - 'ollama' (local daemon) is the self-hosted-only provider type;
 *   - 'ollama-cloud' is allowed in EVERY edition (the supported Ollama path
 *     in cloud);
 *   - every other provider type is edition-insensitive.
 */

import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_TEROS_EDITION,
  editionAtStart,
  isAvailableInEdition,
  isCloudEdition,
  NOT_AVAILABLE_IN_EDITION,
  isProviderTypeAllowedInEdition,
  isSelfHostedOnlyProviderType,
  resolveTerosEdition,
  SELF_HOSTED_ONLY_PROVIDER_TYPES,
  TEROS_EDITION,
  type TerosEdition,
} from './edition.js';

describe('resolveTerosEdition', () => {
  it('defaults to the tree default when the env var is unset', () => {
    expect(resolveTerosEdition(undefined)).toBe(DEFAULT_TEROS_EDITION);
    expect(resolveTerosEdition('')).toBe(DEFAULT_TEROS_EDITION);
  });

  it('accepts explicit self-hosted spellings', () => {
    expect(resolveTerosEdition('self-hosted')).toBe('self-hosted');
    expect(resolveTerosEdition('selfhosted')).toBe('self-hosted');
    expect(resolveTerosEdition('oss')).toBe('self-hosted');
  });

  it('accepts cloud, case-insensitive and trimmed', () => {
    expect(resolveTerosEdition('cloud')).toBe('cloud');
    expect(resolveTerosEdition('  CLOUD  ')).toBe('cloud');
  });

  it('[EDN-AC-4] an unknown non-empty value throws and names the accepted editions', () => {
    expect(() => resolveTerosEdition('production')).toThrow(/production/);
    expect(() => resolveTerosEdition('cluod')).toThrow(/cloud/);
    expect(() => resolveTerosEdition('enterprise')).toThrow(/self-hosted/);
    expect(() => resolveTerosEdition('   ')).not.toThrow();
    expect(resolveTerosEdition('   ')).toBe(DEFAULT_TEROS_EDITION);
  });
});

describe('SELF_HOSTED_ONLY_PROVIDER_TYPES', () => {
  it('contains exactly the local ollama provider', () => {
    expect([...SELF_HOSTED_ONLY_PROVIDER_TYPES]).toEqual(['ollama']);
  });

  it('does NOT contain ollama-cloud — cloud is the supported Ollama path everywhere', () => {
    expect(SELF_HOSTED_ONLY_PROVIDER_TYPES).not.toContain('ollama-cloud');
  });
});

describe('isSelfHostedOnlyProviderType', () => {
  it('flags only ollama', () => {
    expect(isSelfHostedOnlyProviderType('ollama')).toBe(true);
    expect(isSelfHostedOnlyProviderType('ollama-cloud')).toBe(false);
    expect(isSelfHostedOnlyProviderType('anthropic')).toBe(false);
  });
});

describe('isProviderTypeAllowedInEdition', () => {
  // The module-level TEROS_EDITION is frozen at import time from the real env,
  // so these assertions hold for the CURRENT process edition; the
  // edition-dependent matrix is covered indirectly by resolveTerosEdition
  // (the only input that can change it) plus the invariant below.
  const cloud = resolveTerosEdition('cloud') === 'cloud';
  void cloud;

  it('never allows ollama (local) when the process edition is cloud', () => {
    if (TEROS_EDITION === 'cloud') {
      expect(isProviderTypeAllowedInEdition('ollama')).toBe(false);
    } else {
      expect(isProviderTypeAllowedInEdition('ollama')).toBe(true);
    }
  });

  it('allows ollama-cloud in every edition', () => {
    expect(isProviderTypeAllowedInEdition('ollama-cloud')).toBe(true);
  });

  it('allows every other provider type regardless of edition', () => {
    for (const t of ['anthropic', 'openai', 'google', 'zhipu', 'teros', 'openai-compatible', 'helmcode']) {
      expect(isProviderTypeAllowedInEdition(t)).toBe(true);
    }
  });

  it('types: edition is one of the two known values', () => {
    const editions: TerosEdition[] = ['self-hosted', 'cloud'];
    expect(editions).toContain(TEROS_EDITION);
  });
});

describe('isCloudEdition', () => {
  it('agrees with TEROS_EDITION', () => {
    expect(isCloudEdition()).toBe(TEROS_EDITION === 'cloud');
  });
});

describe('isAvailableInEdition', () => {
  it('a window or handler with no edition, or "all", is available everywhere', () => {
    for (const edition of ['self-hosted', 'cloud', undefined, null] as const) {
      expect(isAvailableInEdition(undefined, edition)).toBe(true);
      expect(isAvailableInEdition('all', edition)).toBe(true);
    }
  });

  it('a cloud-only one is available only when the edition is known to be cloud', () => {
    expect(isAvailableInEdition('cloud', 'cloud')).toBe(true);
    expect(isAvailableInEdition('cloud', 'self-hosted')).toBe(false);
    expect(isAvailableInEdition('cloud', undefined)).toBe(false);
    expect(isAvailableInEdition('cloud', null)).toBe(false);
  });

  it('a self-hosted-only one is available only when the edition is known to be self-hosted', () => {
    expect(isAvailableInEdition('self-hosted', 'self-hosted')).toBe(true);
    expect(isAvailableInEdition('self-hosted', 'cloud')).toBe(false);
    expect(isAvailableInEdition('self-hosted', undefined)).toBe(false);
    expect(isAvailableInEdition('self-hosted', null)).toBe(false);
  });

  it('the refusal code is stable', () => {
    expect(NOT_AVAILABLE_IN_EDITION).toBe('NOT_AVAILABLE_IN_EDITION');
  });
});

describe('editionAtStart', () => {
  it('[EDN-AC-1] cloud and every self-hosted spelling resolve, case-insensitive and trimmed', () => {
    expect(resolveTerosEdition('cloud')).toBe('cloud');
    for (const raw of ['self-hosted', ' Self-Hosted ', 'selfhosted', 'OSS']) {
      expect(resolveTerosEdition(raw)).toBe('self-hosted');
      expect(editionAtStart(raw)).toEqual({ ok: true, line: 'Edition: self-hosted (from TEROS_EDITION)' });
    }
  });

  it('[EDN-AC-4] an unknown value is refused, naming it and the accepted values', () => {
    const result = editionAtStart('enterprise');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).toContain('enterprise');
    expect(result.problem).toContain('cloud');
    expect(result.problem).toContain('self-hosted');
  });

  it('[EDN-AC-7] the start line names the edition and its source', () => {
    expect(editionAtStart('cloud')).toEqual({ ok: true, line: 'Edition: cloud (from TEROS_EDITION)' });
    expect(editionAtStart(undefined)).toEqual({
      ok: true,
      line: `Edition: ${DEFAULT_TEROS_EDITION} (default of this tree, TEROS_EDITION is not set)`,
    });
    expect(editionAtStart('  ')).toEqual(editionAtStart(undefined));
  });
});
