import { isProviderTypeAllowedInEdition } from '@teros/shared';
import { terosProviderAvailable } from '../models/providers/teros.js';

export function isProviderTypeAvailable(providerType: string): boolean {
  if (providerType === 'teros' && !terosProviderAvailable()) return false;
  return isProviderTypeAllowedInEdition(providerType);
}
