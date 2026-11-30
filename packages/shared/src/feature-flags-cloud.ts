import type { FeatureFlagDefinition } from './feature-flags';

export const CLOUD_FEATURE_FLAGS: Array<{ after: string; flags: Record<string, FeatureFlagDefinition> }> = [];

export const CLOUD_FLAG_DESCRIPTIONS: Record<string, string> = {};
