import type { RequirementSource } from '@teros/shared';
import type { SecretsManager } from '../../secrets/secrets-manager';

export type SecretKind = 'system' | 'mca';

export function secretSource(
  secretsManager: Pick<SecretsManager, 'sourceOf'>,
  kind: SecretKind,
  name: string,
): RequirementSource {
  return secretsManager.sourceOf(kind, name) ?? 'none';
}
