/**
 * API key resolution for provider adapters.
 *
 * Only the key passed in config (the provider record). No environment
 * variable, no credentials file, no other provider.
 *
 * @spec PCRED-REQ-1
 * @spec PREG-REQ-3
 */

import { log } from '../../logger';
import type { LLMConfig } from '../LLMClientFactory';

const MODULE = 'LLMClientFactory';

/** @spec PCRED-REQ-1 */
export async function resolveOpenAIApiKey(config: LLMConfig['openai']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit OpenAI API key');
    return config.apiKey;
  }

  throw new Error('No OpenAI API key available.\n' + 'Add an OpenAI provider and store its API key.');
}

export async function resolveOpenRouterApiKey(config: LLMConfig['openrouter']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit OpenRouter API key');
    return config.apiKey;
  }

  throw new Error('No OpenRouter API key available.\n' + 'Configure a provider in the UI with your API key.');
}

export async function resolveGeminiApiKey(config: LLMConfig['google']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Google AI API key');
    return config.apiKey;
  }

  throw new Error('No Google AI API key available.\n' + 'Configure a provider in the UI with your API key.');
}

export async function resolveZhipuApiKey(config: LLMConfig['zhipu']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Zhipu API key');
    return config.apiKey;
  }

  throw new Error('No Zhipu API key available.\n' + 'Configure a provider in the UI with your API key.');
}

export async function resolveMiniMaxApiKey(config: LLMConfig['minimax']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit MiniMax API key');
    return config.apiKey;
  }

  throw new Error(
    'No MiniMax API key available.\n' + 'Configure a provider in the UI with your Token Plan API key.',
  );
}

export async function resolveTerosApiKey(config: LLMConfig['teros']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Teros API key');
    return config.apiKey;
  }

  throw new Error(
    'No Teros API key available.\n' + 'Teros system provider is not configured (missing fireworks secret).',
  );
}

export async function resolveCloudflareApiKey(config: LLMConfig['cloudflare']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Cloudflare API key');
    return config.apiKey;
  }

  throw new Error(
    'No Cloudflare API key available.\n' + 'Configure a provider in the UI with your Cloudflare API token.',
  );
}

export async function resolveFireworksApiKey(config: LLMConfig['fireworks']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Fireworks AI API key');
    return config.apiKey;
  }

  throw new Error(
    'No Fireworks AI API key available.\n' + 'Configure a provider in the UI with your Fireworks API key.',
  );
}

export async function resolveTogetherApiKey(config: LLMConfig['together']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Together AI API key');
    return config.apiKey;
  }

  throw new Error(
    'No Together AI API key available.\n' + 'Configure a provider in the UI with your Together API key.',
  );
}

export async function resolveHelmcodeApiKey(config: LLMConfig['helmcode']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Helmcode API key');
    return config.apiKey;
  }

  throw new Error(
    'No Helmcode API key available.\n' + 'Configure a provider in the UI with your Helmcode API key.',
  );
}

/** @spec PCRED-REQ-1 */
export async function resolveAnthropicApiKey(config: LLMConfig['anthropic']): Promise<string> {
  if (config?.apiKey) {
    log.debug(MODULE, 'Using explicit Anthropic API key');
    return config.apiKey;
  }

  throw new Error('No Anthropic API key available. Add an Anthropic provider and store its API key.');
}
