/**
 * @teros/core - Core conversation processing for Teros agents
 */

export type {
  CompactionCheckResult,
  CompactionConfig,
  CompactionResult,
  PruneConfig,
  PruneResult,
  StaticPromptComponents,
} from './compaction';
// Compaction
export {
  CompactionService,
  estimateConversationTokens,
  estimateMessageTokens,
  estimateStaticPromptTokens,
  estimateTokens,
} from './compaction';
export type { PartInput, PromptInput } from './conversation/ConversationManager';
// Conversation Management (main exports)
export { ConversationManager } from './conversation/ConversationManager';
export {
  ChannelWorker,
  type ChannelWorkerDeps,
  type EnqueueResult,
  type WorkerInspectSnapshot,
  type WorkerLifecycle,
  type WorkerPhase,
  WorkerCancelledError,
} from './conversation/ChannelWorker';
export { ChannelWorkerRegistry } from './conversation/ChannelWorkerRegistry';
export {
  boundaryAware,
  type BoundaryKind,
  DEFAULT_STRATEGY,
  endOfTurnOnly,
  hardInterrupt,
  type InterruptContext,
  type InterruptDecision,
  type InterruptKind,
  postTurnFifo,
  resolveStrategy,
  type StrategyId,
  type TurnInterruptStrategy,
} from './conversation/InterruptStrategy';
export { MessageProcessor, synthesizeOrphans } from './conversation/MessageProcessor';
export { reconcileChannel, type ReconcileResult } from './conversation/TurnReconciler';
export type { ErrorContext, ErrorType } from './errors/AgentError';
// Errors
export {
  AgentError,
  LLMError,
  NetworkError,
  SessionError,
  ToolError,
  ValidationError,
  MessageOutputLengthError,
} from './errors/AgentError';
// ID Generation
export {
  generateAgentId,
  generateAppId,
  generateBoardId,
  generateChannelId,
  generateColumnId,
  generateEventId,
  generateId,
  generateMessageId,
  generateProjectId,
  generateSessionId,
  generateSessionUsageId,
  generateSkillId,
  generateTaskId,
  generateToolExecutionId,
  generateUsageEventId,
  generateUsageRollupId,
  generateUserId,
  generateUserVolumeId,
  generateWorkspaceId,
  generateWorkspaceVolumeId,
  getIdPrefix,
  ID_PREFIXES,
  validateIdPrefix,
} from './ids';
export { type Clock, SystemClock, FixedClock } from './runtime/Clock';
export { type IdGenerator, RandomIdGenerator, SeededIdGenerator } from './runtime/IdGenerator';
export { AnthropicLLMAdapter } from './llm/AnthropicLLMAdapter';
export { AnthropicOAuthAdapter } from './llm/AnthropicOAuthAdapter';
export type { GeminiConfig } from './llm/GeminiLLMAdapter';
export { GeminiLLMAdapter } from './llm/GeminiLLMAdapter';
// Codex OAuth (for ChatGPT Pro/Plus subscription)
export type { CodexOAuthTokens, CodexDeviceCodeResponse } from './llm/CodexOAuth';
export {
  requestDeviceCode,
  pollForDeviceToken,
  refreshCodexTokens,
  codexTokensNeedRefresh,
  extractAccountId as extractCodexAccountId,
  CODEX_OAUTH_CONFIG,
} from './llm/CodexOAuth';
export { OpenAICodexOAuthAdapter } from './llm/OpenAICodexOAuthAdapter';
export {
  buildOpenAIChatParams,
  recoverChatParams,
  resolveOpenAIChatCapabilities,
  UNKNOWN_MODEL_CAPABILITIES,
  DEFAULT_OPENAI_TEMPERATURE,
  type OpenAIChatCapabilities,
  type OpenAIChatParamsPlan,
  type ToolReasoningPolicy,
} from './llm/openai-model-capabilities';
export type { ClaudeCodeCredentials } from './llm/ClaudeCodeCredentials';
export type { OllamaConfig } from './llm/OllamaLLMAdapter';
export { OllamaLLMAdapter } from './llm/OllamaLLMAdapter';
export type { OpenAICompatibleConfig } from './llm/OpenAICompatibleLLMAdapter';
export { OpenAICompatibleLLMAdapter } from './llm/OpenAICompatibleLLMAdapter';
export type { OpenAIConfig } from './llm/OpenAILLMAdapter';
export { OpenAILLMAdapter } from './llm/OpenAILLMAdapter';
// Claude Code Credentials (from Claude Code CLI)
export {
  getClaudeCodeAccessToken,
  hasClaudeCodeCredentials,
  loadClaudeCodeCredentials,
  refreshClaudeCodeToken,
} from './llm/ClaudeCodeCredentials';
export type { ClaudeOAuthTokens } from './llm/ClaudeOAuth';
// Claude OAuth (for Claude Max subscription)
export {
  exchangeCodeForTokens,
  generateAuthorizationUrl,
  getOAuthAccessToken,
  getOAuthBetaHeaders,
  hasOAuthTokens,
  loadOAuthTokens,
  oauthConfig,
  refreshOAuthTokens,
  saveOAuthTokens,
  tokensNeedRefresh,
} from './llm/ClaudeOAuth';
// LLM
export type {
  ILLMClient,
  LLMFinishInfo,
  LLMResponse,
  LLMUsageInfo,
  LlmLane,
  StreamingCallbacks,
  StreamMessageOptions,
  ToolDefinition,
} from './llm/ILLMClient';
export { ImagePipeline, type ProcessedImage } from './llm/ImagePipeline';
export {
  setVisionCatalog,
  clearVisionCatalog,
  lookupCatalogVision,
  type VisionCatalogEntry,
} from './llm/vision-catalog';
export {
  decInflight,
  getInflightSnapshot,
  getInflightTotal,
  incInflight,
} from './llm/inflight-gauge';
export {
  countTokensForProvider,
  encodingForProvider,
  estimateCostUsd,
  estimateCostBreakdownUsd,
} from './llm/token-counter';
export type { CostBreakdownInput, CostBreakdownUsd } from './llm/token-counter';
export { lookupModelPrice, lookupModelPriceAt } from './llm/model-pricing';
export type { ModelPrice } from './llm/model-pricing';
export type { LLMConfig } from './llm/LLMClientFactory';
export { LLMClientFactory } from './llm/LLMClientFactory';
export type { Claude45Model, ModelId, Provider } from './llm/models';

// Model IDs and constants
export {
  CLAUDE_4_5,
  DEFAULT_MODELS,
  MODEL_IDS,
} from './llm/models';
export type { ZhipuConfig } from './llm/ZhipuLLMAdapter';
export { ZhipuLLMAdapter } from './llm/ZhipuLLMAdapter';
// Logging
export { createLogger, log, logError, logger } from './logger';
// MCA Auth Types
export type {
  ApiKeyField,
  ApiKeyInfo,
  AppAuthInfo,
  AppCredentialStatus,
  GitHubInstallationSummary,
  GitHubSavedBranch,
  McaAuthType,
  McaOAuthConfig,
  McaOAuthState,
  OAuthInfo,
  OAuthTokenResponse,
  UserCredentials,
} from './mca/types';
export { NoOpMemoryHooks } from './memory';

// Memory
export type { IMemoryHooks, MemoryHookOptions, ResponseMetadata } from './memory/IMemoryHooks';
// Prompts
export { SystemPromptBuilder } from './prompts/SystemPromptBuilder';
export { generateProjectTree } from './prompts/tree-generator';
// Queue
export { MessageQueue } from './queue/MessageQueue';
export * from './queue/types';
export { InMemorySessionStore } from './session/InMemorySessionStore';
export { SessionLockManager } from './session/SessionLockManager';
// Session Management
export { type MessagesForLLM, SessionStore, filterRedactedForViewer } from './session/SessionStore';
export * from './session/types';
// Streaming
export {
  type LLMUsageData,
  type MessageCompleteCallback,
  type StreamCallback,
  StreamPublisher,
} from './streaming/StreamPublisher';
export * from './streaming/types';
export type {
  RecordedCall,
  RecordedEvent,
  Recording,
} from './testing/LLMRecorder';
// Testing utilities
export {
  createSimpleMockAdapter,
  hashInput,
  loadOrCreateRecording,
  MockLLMAdapter,
  RecordingLLMAdapter,
} from './testing/LLMRecorder';
// Tools (MCP)
export type { IToolExecutor, ToolExecutionOptions } from './tools/IToolExecutor';
export { MCPToolExecutor } from './tools/MCPToolExecutor';
export { MCPToolManager } from './tools/MCPToolManager';
