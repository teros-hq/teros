/**
 * Builtin provider adapters. Each one is the body of the old factory switch
 * for that id, plus the client-manager config and the testProvider config.
 *
 * `openai-codex-oauth` was removed with the ChatGPT subscription sign-in
 * (PCRED-REQ-7). It is not in this list.
 *
 * @spec PREG-REQ-3
 * @spec PREG-REQ-6
 */

import { isCloudEdition, providerRequiresStoredSecret, type ProviderTypeId } from '@teros/shared';
import { log } from '../../logger';
import { AnthropicLLMAdapter } from '../AnthropicLLMAdapter';
import type { LLMConfig } from '../LLMClientFactory';
import { GeminiLLMAdapter } from '../GeminiLLMAdapter';
import { OllamaLLMAdapter } from '../OllamaLLMAdapter';
import { OpenAICompatibleLLMAdapter } from '../OpenAICompatibleLLMAdapter';
import { OpenAILLMAdapter } from '../OpenAILLMAdapter';
import { OpenRouterLLMAdapter } from '../OpenRouterLLMAdapter';
import { ZhipuLLMAdapter } from '../ZhipuLLMAdapter';
import {
  resolveAnthropicApiKey,
  resolveCloudflareApiKey,
  resolveFireworksApiKey,
  resolveGeminiApiKey,
  resolveHelmcodeApiKey,
  resolveMiniMaxApiKey,
  resolveOpenAIApiKey,
  resolveOpenRouterApiKey,
  resolveTerosApiKey,
  resolveTogetherApiKey,
  resolveZhipuApiKey,
} from './resolve-keys';
import type {
  ProviderAdapter,
  ProviderCacheInput,
  ProviderCredentialField,
  ProviderTestPlan,
} from './types';

const MODULE = 'LLMClientFactory';

const apiKeyField: ProviderCredentialField = { name: 'apiKey', required: true, source: 'secret' };

function cacheKeyOf(input: ProviderCacheInput, includeTemperature: boolean): string {
  let key = `${input.providerId}:${input.modelString}`;
  if (includeTemperature && input.compatibleTemperature !== undefined) {
    key += `:t=${input.compatibleTemperature}`;
  }
  if (input.reasoningEffort !== undefined) {
    key += `:r=${input.reasoningEffort}`;
  }
  return key;
}

function factoryPlan(config: LLMConfig): ProviderTestPlan {
  return { kind: 'factory', config };
}

function base(id: ProviderTypeId, fields: readonly ProviderCredentialField[] = [apiKeyField]): Pick<
  ProviderAdapter,
  | 'id'
  | 'requiresStoredSecret'
  | 'credentialFields'
  | 'discovery'
  | 'acceptsCustomModel'
  | 'usesCompatibleTemperature'
  | 'cacheKey'
  | 'models'
  | 'catalogOrder'
> {
  return {
    id,
    requiresStoredSecret: providerRequiresStoredSecret(id),
    credentialFields: fields,
    discovery: 'catalog',
    acceptsCustomModel: false,
    usesCompatibleTemperature: false,
    cacheKey: (input) => cacheKeyOf(input, false),
    models: [],
    catalogOrder: 0,
  };
}

const anthropic: ProviderAdapter = {
  ...base('anthropic'),
  async buildClient(config) {
    if (!config.anthropic?.model) throw new Error('Anthropic model is required');
    const apiKey = await resolveAnthropicApiKey(config.anthropic);
    return new AnthropicLLMAdapter({
      apiKey,
      model: config.anthropic.model,
      defaultMaxTokens: config.anthropic.maxTokens,
    });
  },
  turnConfig(input) {
    return {
      provider: 'anthropic',
      anthropic: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'anthropic',
      anthropic: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const openai: ProviderAdapter = {
  ...base('openai'),
  async buildClient(config) {
    if (!config.openai?.model) throw new Error('OpenAI model is required');
    const openaiApiKey = await resolveOpenAIApiKey(config.openai);
    log.info(MODULE, '✅ Using OpenAI provider');
    return new OpenAILLMAdapter({
      apiKey: openaiApiKey,
      model: config.openai.model,
      defaultMaxTokens: config.openai.maxTokens,
      capabilities: config.openai.capabilities,
    });
  },
  turnConfig(input) {
    return {
      provider: 'openai',
      openai: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'openai',
      openai: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const openrouter: ProviderAdapter = {
  ...base('openrouter', [apiKeyField]),
  acceptsCustomModel: true,
  async buildClient(config) {
    if (!config.openrouter?.model) throw new Error('OpenRouter model is required');
    const openrouterApiKey = await resolveOpenRouterApiKey(config.openrouter);
    log.info(MODULE, '✅ Using OpenRouter provider', {
      model: config.openrouter.model,
      isAutoRouting: config.openrouter.model === 'openrouter/auto',
      routingStrategy: config.openrouter.routingStrategy,
    });
    return new OpenRouterLLMAdapter({
      apiKey: openrouterApiKey,
      model: config.openrouter.model,
      defaultMaxTokens: config.openrouter.maxTokens,
      routingStrategy: config.openrouter.routingStrategy,
      allowFallbacks: config.openrouter.allowFallbacks,
      providerOrder: config.openrouter.providerOrder,
      ignoreProviders: config.openrouter.ignoreProviders,
      siteUrl: config.openrouter.siteUrl,
      appName: config.openrouter.appName,
    });
  },
  turnConfig(input) {
    return {
      provider: 'openrouter',
      openrouter: {
        apiKey: input.apiKey!,
        model: input.modelString,
        maxTokens: input.maxTokens,
        routingStrategy: input.providerConfig?.routingStrategy,
        allowFallbacks: input.providerConfig?.allowFallbacks ?? true,
        providerOrder: input.providerConfig?.providerOrder,
        ignoreProviders: input.providerConfig?.ignoreProviders,
      },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'openrouter',
      openrouter: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const google: ProviderAdapter = {
  ...base('google'),
  async buildClient(config) {
    if (!config.google?.model) throw new Error('Google AI model is required');
    const geminiApiKey = await resolveGeminiApiKey(config.google);
    log.info(MODULE, '✅ Using Google Gemini provider', { model: config.google.model });
    return new GeminiLLMAdapter({
      apiKey: geminiApiKey,
      model: config.google.model,
      defaultMaxTokens: config.google.maxTokens,
    });
  },
  turnConfig(input) {
    return {
      provider: 'google',
      google: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'google',
      google: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const zhipu: ProviderAdapter = {
  ...base('zhipu'),
  async buildClient(config) {
    if (!config.zhipu?.model) throw new Error('Zhipu model is required');
    const apiKey = await resolveZhipuApiKey(config.zhipu);
    return new ZhipuLLMAdapter({
      apiKey,
      model: config.zhipu.model,
      defaultMaxTokens: config.zhipu.maxTokens,
      baseUrl: config.zhipu.baseUrl,
      useChina: config.zhipu.useChina,
    });
  },
  turnConfig(input) {
    return {
      provider: 'zhipu',
      zhipu: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'zhipu',
      zhipu: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const zhipuCoding: ProviderAdapter = {
  ...base('zhipu-coding'),
  async buildClient(config) {
    if (!config.zhipu?.model) throw new Error('Zhipu model is required');
    const apiKey = await resolveZhipuApiKey(config.zhipu);
    return new ZhipuLLMAdapter({
      apiKey,
      model: config.zhipu.model,
      defaultMaxTokens: config.zhipu.maxTokens,
      baseUrl: 'https://api.z.ai/api/coding/paas/v4/',
    });
  },
  turnConfig(input) {
    return {
      provider: 'zhipu-coding',
      zhipu: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'zhipu-coding',
      zhipu: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const ollama: ProviderAdapter = {
  ...base('ollama', [{ name: 'baseUrl', required: true, source: 'config' }]),
  discovery: 'ollama',
  async buildClient(config) {
    if (!config.ollama?.model) throw new Error('Ollama model is required');
    if (!config.ollama?.baseUrl) throw new Error('Ollama baseUrl is required');
    log.info(MODULE, '✅ Using Ollama provider', {
      baseUrl: config.ollama.baseUrl,
      model: config.ollama.model,
    });
    return new OllamaLLMAdapter({
      baseUrl: config.ollama.baseUrl,
      model: config.ollama.model,
      defaultMaxTokens: config.ollama.maxTokens,
    });
  },
  turnConfig(input) {
    return {
      provider: 'ollama',
      ollama: {
        baseUrl: input.providerConfig?.baseUrl || 'http://midgar:11434',
        model: input.modelString,
        maxTokens: input.maxTokens,
      },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'ollama',
      ollama: {
        baseUrl: input.config?.baseUrl || 'http://localhost:11434',
        model: input.modelString,
      },
    });
  },
};

const ollamaCloud: ProviderAdapter = {
  ...base('ollama-cloud'),
  acceptsCustomModel: true,
  async buildClient(config) {
    const cloudConfig = config['ollama-cloud'];
    if (!cloudConfig?.model) throw new Error('Ollama Cloud model is required');
    if (!cloudConfig?.apiKey) {
      throw new Error(
        'Ollama Cloud API key is required.\n' + 'Get your API key at: https://ollama.com/settings/api-keys',
      );
    }
    log.info(MODULE, '✅ Using Ollama Cloud provider', { model: cloudConfig.model });
    return new OllamaLLMAdapter({
      baseUrl: 'https://ollama.com',
      model: cloudConfig.model,
      apiKey: cloudConfig.apiKey,
      defaultMaxTokens: cloudConfig.maxTokens,
    });
  },
  turnConfig(input) {
    return {
      provider: 'ollama-cloud',
      'ollama-cloud': { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'ollama-cloud',
      'ollama-cloud': { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const openaiCompatible: ProviderAdapter = {
  ...base('openai-compatible', [
    { name: 'apiKey', required: false, source: 'secret' },
    { name: 'baseUrl', required: true, source: 'config' },
    { name: 'customHeaders', required: false, source: 'config' },
    { name: 'model', required: false, source: 'config' },
  ]),
  discovery: 'openai-compatible',
  usesCompatibleTemperature: true,
  cacheKey: (input) => cacheKeyOf(input, true),
  async buildClient(config) {
    if (!config['openai-compatible']?.baseUrl) throw new Error('openai-compatible: baseUrl is required');
    if (!config['openai-compatible']?.model) throw new Error('openai-compatible: model is required');
    log.info(MODULE, 'Creating OpenAI-compatible client', { baseUrl: config['openai-compatible'].baseUrl });
    return new OpenAICompatibleLLMAdapter({
      baseUrl: config['openai-compatible'].baseUrl,
      model: config['openai-compatible'].model,
      apiKey: config['openai-compatible'].apiKey,
      customHeaders: config['openai-compatible'].customHeaders,
      defaultMaxTokens: config['openai-compatible'].maxTokens,
      discoveredModel: !isCloudEdition(),
      temperature: config['openai-compatible'].temperature,
      supportsVision: config['openai-compatible'].supportsVision,
      reasoningEffort: config['openai-compatible'].reasoningEffort,
    });
  },
  turnConfig(input) {
    return {
      provider: 'openai-compatible',
      'openai-compatible': {
        baseUrl: input.providerConfig?.baseUrl,
        model: input.modelString,
        apiKey: input.apiKey,
        customHeaders: input.providerConfig?.customHeaders,
        maxTokens: input.maxTokens,
        temperature: input.compatibleTemperature,
        supportsVision: isCloudEdition() ? undefined : input.capabilities?.vision === true,
        reasoningEffort: input.reasoningEffort,
      },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'openai-compatible',
      'openai-compatible': {
        baseUrl: input.config?.baseUrl,
        model: input.modelString,
        apiKey: input.apiKey,
        customHeaders: input.config?.customHeaders,
      },
    });
  },
};

const minimax: ProviderAdapter = {
  ...base('minimax'),
  async buildClient(config) {
    if (!config.minimax?.model) throw new Error('MiniMax model is required');
    const minimaxApiKey = await resolveMiniMaxApiKey(config.minimax);
    log.info(MODULE, '✅ Using MiniMax provider (Anthropic-compatible)', { model: config.minimax.model });
    return new AnthropicLLMAdapter({
      apiKey: minimaxApiKey,
      model: config.minimax.model,
      defaultMaxTokens: config.minimax.maxTokens,
      baseURL: 'https://api.minimax.io/anthropic',
      providerName: 'MiniMax',
    });
  },
  turnConfig(input) {
    return {
      provider: 'minimax',
      minimax: { apiKey: input.apiKey!, model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    return factoryPlan({
      provider: 'minimax',
      minimax: { apiKey: input.apiKey!, model: input.modelString },
    });
  },
};

const teros: ProviderAdapter = {
  ...base('teros', []),
  async buildClient(config) {
    if (!config.teros?.model) throw new Error('Teros model is required');
    const terosApiKey = await resolveTerosApiKey(config.teros);
    const baseUrl = config.teros.baseUrl ?? 'https://api.fireworks.ai/inference/v1';
    const actualProvider = config.teros.actualProvider ?? 'fireworks';
    log.info(MODULE, '✅ Using Teros provider', { model: config.teros.model, actualProvider });
    return new OpenAICompatibleLLMAdapter({
      baseUrl,
      apiKey: terosApiKey,
      model: config.teros.model,
      defaultMaxTokens: config.teros.maxTokens,
      actualProvider,
      reasoningEffort: config.teros.reasoningEffort,
      supportsVision: config.teros.vision,
    });
  },
  turnConfig() {
    // The turn client is the size router, registered by the backend runtime.
    throw new Error('Teros provider config missing for a teros turn (TPROV-REQ-4)');
  },
  testPlan(): ProviderTestPlan {
    return { kind: 'teros-router' };
  },
  cacheKey(input) {
    if (!input.terosRouting) {
      throw new Error('Teros provider config missing for a teros turn (TPROV-REQ-4)');
    }
    throw new Error('Teros cache key is registered with the turn runtime');
  },
};

function fixedCompatible(opts: {
  id: ProviderTypeId;
  baseUrl: string;
  actualProvider: string;
  modelError: string;
  testKeyError: string;
  logLine: string;
  read: (config: LLMConfig) => { apiKey?: string; model?: string; maxTokens?: number } | undefined;
  resolve: (block: { apiKey?: string; model?: string; maxTokens?: number }) => Promise<string>;
  assign(config: LLMConfig, block: { apiKey: string; model: string; maxTokens?: number }): void;
}): ProviderAdapter {
  return {
    ...base(opts.id),
    async buildClient(config) {
      const block = opts.read(config);
      if (!block?.model) throw new Error(opts.modelError);
      const apiKey = await opts.resolve(block);
      log.info(MODULE, opts.logLine, { model: block.model });
      return new OpenAICompatibleLLMAdapter({
        baseUrl: opts.baseUrl,
        apiKey,
        model: block.model,
        defaultMaxTokens: block.maxTokens,
        actualProvider: opts.actualProvider,
      });
    },
    turnConfig(input) {
      const config = { provider: opts.id } as LLMConfig;
      opts.assign(config, { apiKey: input.apiKey ?? '', model: input.modelString, maxTokens: input.maxTokens });
      return config;
    },
    testPlan(input) {
      if (!input.apiKey) return { kind: 'error', error: opts.testKeyError };
      const config = { provider: opts.id } as LLMConfig;
      opts.assign(config, { apiKey: input.apiKey, model: input.modelString });
      return factoryPlan(config);
    },
  };
}

const cloudflare: ProviderAdapter = {
  ...base('cloudflare', [apiKeyField, { name: 'accountId', required: true, source: 'config' }]),
  async buildClient(config) {
    if (!config.cloudflare?.model) throw new Error('Cloudflare model is required');
    if (!config.cloudflare?.accountId) throw new Error('Cloudflare accountId is required');
    const cfApiKey = await resolveCloudflareApiKey(config.cloudflare);
    const baseUrl = `https://api.cloudflare.com/client/v4/accounts/${config.cloudflare.accountId}/ai/v1`;
    log.info(MODULE, '✅ Using Cloudflare provider (user-owned Workers AI)', { model: config.cloudflare.model });
    return new OpenAICompatibleLLMAdapter({
      baseUrl,
      apiKey: cfApiKey,
      model: config.cloudflare.model,
      defaultMaxTokens: config.cloudflare.maxTokens,
      actualProvider: 'cloudflare',
    });
  },
  turnConfig(input) {
    return {
      provider: 'cloudflare',
      cloudflare: {
        apiKey: input.apiKey ?? '',
        accountId: input.providerConfig?.accountId ?? '',
        model: input.modelString,
        maxTokens: input.maxTokens,
      },
    };
  },
  testPlan(input) {
    if (!input.apiKey) return { kind: 'error', error: 'No API key configured for Cloudflare provider' };
    if (!input.config?.accountId) return { kind: 'error', error: 'Cloudflare accountId is required in provider config' };
    return factoryPlan({
      provider: 'cloudflare',
      cloudflare: { apiKey: input.apiKey, accountId: input.config.accountId, model: input.modelString },
    });
  },
};

const fireworks = fixedCompatible({
  id: 'fireworks',
  baseUrl: 'https://api.fireworks.ai/inference/v1',
  actualProvider: 'fireworks',
  modelError: 'Fireworks model is required',
  testKeyError: 'No API key configured for Fireworks AI provider',
  logLine: '✅ Using Fireworks AI provider (Zero Data Retention)',
  read: (config) => config.fireworks,
  resolve: resolveFireworksApiKey,
  assign(config, block) {
    config.fireworks = block;
  },
});

const together = fixedCompatible({
  id: 'together',
  baseUrl: 'https://api.together.ai/v1',
  actualProvider: 'together',
  modelError: 'Together model is required',
  testKeyError: 'No API key configured for Together AI provider',
  logLine: '✅ Using Together AI provider',
  read: (config) => config.together,
  resolve: resolveTogetherApiKey,
  assign(config, block) {
    config.together = block;
  },
});

const helmcode = fixedCompatible({
  id: 'helmcode',
  baseUrl: 'https://api.helmcode.com/v1',
  actualProvider: 'helmcode',
  modelError: 'Helmcode model is required',
  testKeyError: 'No API key configured for Helmcode provider',
  logLine: '✅ Using Helmcode provider (EU private inference)',
  read: (config) => config.helmcode,
  resolve: resolveHelmcodeApiKey,
  assign(config, block) {
    config.helmcode = block;
  },
});

const nanBuilders: ProviderAdapter = {
  ...base('nan-builders'),
  async buildClient(config) {
    if (!config['nan-builders']?.model) throw new Error('NaN Builders model is required');
    const nanBuildersApiKey = config['nan-builders'].apiKey;
    if (!nanBuildersApiKey) {
      throw new Error(
        'No NaN Builders API key available.\n' + 'Configure a provider in the UI with your NaN Builders API key.',
      );
    }
    log.info(MODULE, '✅ Using NaN Builders provider (BYOK OpenAI-compatible)', {
      model: config['nan-builders'].model,
    });
    return new OpenAICompatibleLLMAdapter({
      baseUrl: 'https://api.nan.builders/v1',
      apiKey: nanBuildersApiKey,
      model: config['nan-builders'].model,
      defaultMaxTokens: config['nan-builders'].maxTokens,
      actualProvider: 'nan-builders',
    });
  },
  turnConfig(input) {
    return {
      provider: 'nan-builders',
      'nan-builders': { apiKey: input.apiKey ?? '', model: input.modelString, maxTokens: input.maxTokens },
    };
  },
  testPlan(input) {
    if (!input.apiKey) return { kind: 'error', error: 'No API key configured for NaN Builders provider' };
    return factoryPlan({
      provider: 'nan-builders',
      'nan-builders': { apiKey: input.apiKey, model: input.modelString },
    });
  },
};

export const BUILTIN_PROVIDER_ADAPTERS: readonly ProviderAdapter[] = [
  anthropic,
  openai,
  openrouter,
  google,
  zhipu,
  zhipuCoding,
  ollama,
  ollamaCloud,
  minimax,
  openaiCompatible,
  teros,
  cloudflare,
  fireworks,
  together,
  helmcode,
  nanBuilders,
];
