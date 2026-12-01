import type { SetupStatus } from './setup';

export type MemoryService = 'ollama' | 'openai';

export type OllamaState = 'ready' | 'missing' | 'unreachable';

export interface OllamaProbe {
  state: OllamaState;
  baseUrl: string;
  model: string;
  hasModel: boolean;
  models: string[];
}

export type MemoryPullState = 'running' | 'done' | 'failed' | 'cancelled';

export interface MemoryPullJob {
  state: MemoryPullState;
  model: string;
  status: string;
  completedBytes: number;
  totalBytes: number;
  error?: string;
}

export interface MemoryAccount {
  id: string;
  name: string;
  baseUrl: string;
}

export interface MemoryConfig {
  service: MemoryService;
  baseUrl: string;
  model: string;
  vectorSize: number;
  qdrantUrl: string;
}

export type MemoryFailureCode =
  | 'unreachable'
  | 'rejected_key'
  | 'model_missing'
  | 'qdrant'
  | 'size'
  | 'no_key'
  | 'no_account'
  | 'invalid'
  | 'failed';

export interface MemoryCheck {
  ok: boolean;
  message: string;
  code?: MemoryFailureCode;
  detail?: string;
}

export interface MemoryDefaults {
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaVectorSize: number;
  qdrantUrl: string;
  ollamaPullCommand: string;
  onlineModels: Array<{ id: string; vectorSize: number; recommended: boolean }>;
}

export interface MemoryState {
  configured: boolean;
  config: MemoryConfig | null;
  check: MemoryCheck | null;
  ollama: OllamaProbe;
  pull: MemoryPullJob | null;
  accounts: MemoryAccount[];
  defaults: MemoryDefaults;
}

export interface MemoryActivateInput {
  service: MemoryService;
  accountId?: string;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  qdrantUrl?: string;
  qdrantApiKey?: string;
}

export type MemoryActivateResult =
  | { ok: true; message: string; ms?: number; warning?: { code: string; params?: Record<string, string> }; status: SetupStatus }
  | { ok: false; code: MemoryFailureCode; message: string; detail?: string };
