export type DiscoveredModelKind = 'chat' | 'embedding' | 'transcription' | 'speech' | 'rerank' | 'image' | 'other';

export interface DiscoveredModelFacts {
  id: string;
  kind?: DiscoveredModelKind;
  tools?: boolean;
  vision?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
}

const DECLARED_KIND: Record<string, DiscoveredModelKind> = {
  chat: 'chat',
  completion: 'chat',
  completions: 'chat',
  responses: 'chat',
  llm: 'chat',
  vlm: 'chat',
  language: 'chat',
  code: 'chat',
  'text-generation': 'chat',
  'chat-completion': 'chat',
  embedding: 'embedding',
  embeddings: 'embedding',
  'text-embedding': 'embedding',
  'feature-extraction': 'embedding',
  audio_transcription: 'transcription',
  transcription: 'transcription',
  'speech-to-text': 'transcription',
  'automatic-speech-recognition': 'transcription',
  stt: 'transcription',
  audio_speech: 'speech',
  speech: 'speech',
  'text-to-speech': 'speech',
  tts: 'speech',
  audio: 'speech',
  rerank: 'rerank',
  reranker: 'rerank',
  reranking: 'rerank',
  image_generation: 'image',
  image_edit: 'image',
  image: 'image',
  'text-to-image': 'image',
  moderation: 'other',
};

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase());
}

function declaredKind(entry: Record<string, any>): DiscoveredModelKind | undefined {
  for (const field of ['mode', 'type', 'task', 'model_type']) {
    const value = entry[field];
    if (typeof value !== 'string') continue;
    const kind = DECLARED_KIND[value.trim().toLowerCase()];
    if (kind) return kind;
  }
  const outputs = stringList(entry.architecture?.output_modalities);
  if (outputs && outputs.length > 0) {
    if (outputs.includes('text')) return 'chat';
    if (outputs.includes('embeddings') || outputs.includes('embedding')) return 'embedding';
    if (outputs.includes('image')) return 'image';
    if (outputs.includes('audio')) return 'speech';
    return 'other';
  }
  return undefined;
}

function capabilityFlag(entry: Record<string, any>, names: string[]): boolean | undefined {
  const caps = entry.capabilities;
  const list = stringList(caps);
  if (list) return names.some((n) => list.includes(n));
  if (caps && typeof caps === 'object') {
    for (const n of names) if (typeof caps[n] === 'boolean') return caps[n];
  }
  return undefined;
}

function toolSupport(entry: Record<string, any>): boolean | undefined {
  const params = stringList(entry.supported_parameters);
  if (params) return params.includes('tools');
  const flag = capabilityFlag(entry, ['tools', 'function_calling', 'tool_use']);
  if (flag !== undefined) return flag;
  for (const field of ['supports_function_calling', 'supports_tools']) {
    if (typeof entry[field] === 'boolean') return entry[field];
  }
  return undefined;
}

function visionSupport(entry: Record<string, any>): boolean | undefined {
  const inputs = stringList(entry.architecture?.input_modalities);
  if (inputs) return inputs.includes('image');
  const modality = entry.architecture?.modality;
  if (typeof modality === 'string' && modality.includes('->')) {
    return modality.split('->')[0].toLowerCase().includes('image');
  }
  const flag = capabilityFlag(entry, ['vision', 'image_input']);
  if (flag !== undefined) return flag;
  if (typeof entry.supports_vision === 'boolean') return entry.supports_vision;
  return undefined;
}

export function describeDiscoveredModel(entry: unknown): DiscoveredModelFacts | null {
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Record<string, any>;
  const id = typeof e.id === 'string' ? e.id.trim() : '';
  if (!id) return null;
  return {
    id,
    kind: declaredKind(e),
    tools: toolSupport(e),
    vision: visionSupport(e),
    contextWindow:
      positiveInt(e.context_length) ??
      positiveInt(e.max_input_tokens) ??
      positiveInt(e.max_model_len) ??
      positiveInt(e.context_window) ??
      positiveInt(e.top_provider?.context_length),
    maxOutputTokens:
      positiveInt(e.max_output_tokens) ??
      positiveInt(e.top_provider?.max_completion_tokens) ??
      positiveInt(e.max_completion_tokens),
  };
}

export function isChatCandidate(facts: Pick<DiscoveredModelFacts, 'kind'>): boolean {
  return facts.kind === undefined || facts.kind === 'chat';
}
