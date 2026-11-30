import type { ModelDefinition } from '../types';

export const MODELS_TEROS: ModelDefinition[] = [];

export type TerosUpstream = string;

export type TerosSize = 'l' | 'm' | 's';
export const TEROS_SIZES: TerosSize[] = ['l', 'm', 's'];
export const TEROS_SIZE_MODEL_ID: Record<TerosSize, string> = { l: 'teros-l', m: 'teros-m', s: 'teros-s' };

export function sizeOfModelId(modelId: string | undefined | null): TerosSize | null {
  if (modelId === 'teros-l') return 'l';
  if (modelId === 'teros-m') return 'm';
  if (modelId === 'teros-s') return 's';
  return null;
}

export function sizeForLegacyModelId(modelId: string): TerosSize {
  return sizeOfModelId(modelId) ?? 'l';
}

export type TerosReasoningEffort = 'none' | 'low' | 'medium' | 'high';

export interface TerosSizeRoute {
  upstream: TerosUpstream;
  modelString: string;
  reasoningEffort: TerosReasoningEffort;
}

export type TerosFailoverMode = 'off' | 'on-error' | 'cutover';

export interface TerosFailoverSetting {
  mode: TerosFailoverMode;
  upstream: TerosUpstream;
}

export type TerosLane = 'interactive' | 'background';
export const TEROS_LANES: TerosLane[] = ['interactive', 'background'];

export interface TerosSizeRoutes {
  interactive: TerosSizeRoute;
  background: TerosSizeRoute;
}

export interface TerosSizesConfig {
  sizes: Record<TerosSize, TerosSizeRoutes>;
  failover: TerosFailoverSetting;
}

export const DEFAULT_TEROS_SIZES: TerosSizesConfig = {
  sizes: {} as Record<TerosSize, TerosSizeRoutes>,
  failover: { mode: 'off', upstream: '' },
};

export function terosProviderAvailable(): boolean {
  return false;
}
