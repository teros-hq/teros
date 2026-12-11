/**
 * Attach each `models/providers/` file to the provider adapter registry and
 * concatenate them in the historical catalog order.
 *
 * The order is not `PROVIDER_TYPE_IDS` order. OpenRouter's extra file is the
 * second group on the OpenRouter adapter. Groq has rows and no client adapter,
 * so it is a catalog source on the same registry. `openai-compatible` has no
 * static file. The result is not edition-filtered (PREG-REQ-2 stays in the
 * accessors).
 *
 * @spec PREG-REQ-7
 */

import { getProviderAdapterRegistry } from '@teros/core';
import type { ModelDefinition } from './types';
import { MODELS_ANTHROPIC } from './providers/anthropic';
import { MODELS_OPENAI } from './providers/openai';
import { MODELS_GOOGLE } from './providers/google';
import { MODELS_ZHIPU } from './providers/zhipu';
import { MODELS_ZHIPU_CODING } from './providers/zhipu-coding';
import { MODELS_GROQ } from './providers/groq';
import { MODELS_OPENROUTER } from './providers/openrouter';
import { MODELS_OPENROUTER_EXTRA } from './providers/openrouter-extra';
import { MODELS_OLLAMA } from './providers/ollama';
import { MODELS_OLLAMA_CLOUD } from './providers/ollama-cloud';
import { MODELS_MINIMAX } from './providers/minimax';
import { MODELS_TEROS } from './providers/teros';
import { MODELS_CLOUDFLARE } from './providers/cloudflare';
import { MODELS_FIREWORKS } from './providers/fireworks';
import { MODELS_TOGETHER } from './providers/together';
import { MODELS_HELMCODE } from './providers/helmcode';
import { MODELS_NAN_BUILDERS } from './providers/nan-builders';

/**
 * Slots of the old spread in definitions.ts. Not the shared id-list order.
 * A new file takes the next free slot on its adapter.
 */
const CATALOG_ORDER = {
  anthropic: 10,
  openai: 20,
  google: 30,
  zhipu: 40,
  'zhipu-coding': 50,
  groq: 60,
  openrouter: 70,
  ollama: 80,
  'ollama-cloud': 90,
  minimax: 110,
  teros: 120,
  cloudflare: 130,
  fireworks: 140,
  together: 150,
  helmcode: 160,
  'nan-builders': 170,
} as const;

let attached = false;

/** @spec PREG-REQ-7 */
export function ensureProviderCatalog(): void {
  if (attached) return;
  attached = true;
  const registry = getProviderAdapterRegistry();
  registry.attachModels('anthropic', MODELS_ANTHROPIC, CATALOG_ORDER.anthropic);
  registry.attachModels('openai', MODELS_OPENAI, CATALOG_ORDER.openai);
  registry.attachModels('google', MODELS_GOOGLE, CATALOG_ORDER.google);
  registry.attachModels('zhipu', MODELS_ZHIPU, CATALOG_ORDER.zhipu);
  registry.attachModels('zhipu-coding', MODELS_ZHIPU_CODING, CATALOG_ORDER['zhipu-coding']);
  registry.addCatalogSource({ id: 'groq', catalogOrder: CATALOG_ORDER.groq, models: MODELS_GROQ });
  registry.attachModels('openrouter', MODELS_OPENROUTER, CATALOG_ORDER.openrouter);
  registry.attachModels('openrouter', MODELS_OPENROUTER_EXTRA);
  registry.attachModels('ollama', MODELS_OLLAMA, CATALOG_ORDER.ollama);
  registry.attachModels('ollama-cloud', MODELS_OLLAMA_CLOUD, CATALOG_ORDER['ollama-cloud']);
  registry.attachModels('minimax', MODELS_MINIMAX, CATALOG_ORDER.minimax);
  registry.attachModels('teros', MODELS_TEROS, CATALOG_ORDER.teros);
  registry.attachModels('cloudflare', MODELS_CLOUDFLARE, CATALOG_ORDER.cloudflare);
  registry.attachModels('fireworks', MODELS_FIREWORKS, CATALOG_ORDER.fireworks);
  registry.attachModels('together', MODELS_TOGETHER, CATALOG_ORDER.together);
  registry.attachModels('helmcode', MODELS_HELMCODE, CATALOG_ORDER.helmcode);
  registry.attachModels('nan-builders', MODELS_NAN_BUILDERS, CATALOG_ORDER['nan-builders']);
}

/** @spec PREG-REQ-7 */
export function buildModelCatalog(): ModelDefinition[] {
  ensureProviderCatalog();
  return getProviderAdapterRegistry().catalog() as ModelDefinition[];
}
