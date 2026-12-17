/**
 * LLM Recording System
 *
 * Records and plays back LLM API calls for testing.
 * This allows running E2E tests without making actual API calls.
 *
 * Usage:
 * 1. Recording Mode: Use RecordingLLMAdapter to wrap a real adapter
 * 2. Playback Mode: Use MockLLMAdapter to replay recorded responses
 */

import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { ILLMClient, LLMResponse, StreamMessageOptions, ToolCall } from '../llm/ILLMClient';

/**
 * Recorded LLM call
 */
export interface RecordedCall {
  /** Hash of input for matching */
  inputHash: string;
  /** Original input (for debugging) */
  input: {
    messages: any[];
    tools?: any[];
    systemPrompt?: string;
    model?: string;
    temperature?: number;
    maxTokens?: number;
  };
  /** Recorded streaming events */
  events: RecordedEvent[];
  /** Final response */
  response: LLMResponse;
  /** Timestamp when recorded */
  recordedAt: string;
}

export type RecordedEvent =
  | { type: 'text'; chunk: string; delay?: number }
  | { type: 'text_end'; delay?: number }
  | { type: 'tool_call'; toolCall: ToolCall; delay?: number };

/**
 * Recording file format
 */
export interface Recording {
  version: '1.0';
  calls: RecordedCall[];
  metadata: {
    createdAt: string;
    description?: string;
  };
}

type ReplayMessage = { role?: string; info?: { role?: string }; parts: any[] };

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const WEEKDAYS = 'Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday';
const DROPPED_SYNTHETIC_PREFIXES = ['synthetic-context', 'synthetic-turn-context'];
const VOLATILE: [RegExp, string][] = [
  [/\bhttps?:\/\/[^\s/)\]"']+(?=\/static\/)/g, '<origin>'],
  [/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '<time>'],
  [new RegExp(`\\b(?:(?:${WEEKDAYS}),? )?\\d{1,2} (?:${MONTHS}) \\d{4}(?: at \\d{1,2}:\\d{2})?`, 'g'), '<time>'],
  [/\b\d{4}-\d{2}-\d{2}\b/g, '<date>'],
  [/\b[a-z]{2,10}_[0-9a-f]{8,}\b/g, '<id>'],
];

function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    return VOLATILE.reduce((text, [pattern, token]) => text.replace(pattern, token), value);
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  }
  return value;
}

export function replayKey(messages: ReplayMessage[]): string {
  const conversation = messages
    .map((m) => ({
      role: m.info?.role ?? m.role,
      parts: m.parts
        .filter(
          (p) =>
            !(
              p.synthetic &&
              DROPPED_SYNTHETIC_PREFIXES.some((prefix) =>
                String(p.messageID ?? '').startsWith(prefix),
              )
            ),
        )
        .map((p) => {
          if (p.type === 'text') return { type: 'text', text: scrub(p.text) };
          if (p.type === 'tool') return { type: 'tool', name: p.tool, input: scrub(p.state?.input) };
          return { type: p.type };
        }),
    }))
    .filter((m) => m.parts.length > 0);
  return createHash('sha256').update(JSON.stringify(conversation)).digest('hex').slice(0, 16);
}

export function hashInput(options: StreamMessageOptions): string {
  return replayKey(options.messages as unknown as ReplayMessage[]);
}

/**
 * Recording LLM Adapter - Wraps a real adapter and records calls
 */
export class RecordingLLMAdapter implements ILLMClient {
  private calls: RecordedCall[] = [];

  constructor(
    private realAdapter: ILLMClient,
    private recordingPath?: string,
  ) {}

  async streamMessage(options: StreamMessageOptions): Promise<LLMResponse> {
    const inputHash = hashInput(options);
    const events: RecordedEvent[] = [];

    // Wrap callbacks to record events. We capture the delay (ms since the previous event) so that
    // the replay reproduces the streaming RHYTHM — needed for timing tests such as cutting a
    // turn in progress (Stop): without pauses the turn would end instantly and there would be nothing to cut.
    const originalCallbacks = options.callbacks;
    let lastEventAt = Date.now();
    const sinceLast = () => {
      const now = Date.now();
      const d = now - lastEventAt;
      lastEventAt = now;
      return d;
    };
    const wrappedCallbacks = {
      onText: async (chunk: string) => {
        events.push({ type: 'text', chunk, delay: sinceLast() });
        await originalCallbacks?.onText?.(chunk);
      },
      onTextEnd: async () => {
        events.push({ type: 'text_end', delay: sinceLast() });
        await originalCallbacks?.onTextEnd?.();
      },
      onToolCall: async (toolCall: ToolCall) => {
        events.push({ type: 'tool_call', toolCall, delay: sinceLast() });
        await originalCallbacks?.onToolCall?.(toolCall);
      },
      onThinking: originalCallbacks?.onThinking,
    };

    // Call real adapter
    const response = await this.realAdapter.streamMessage({
      ...options,
      callbacks: wrappedCallbacks,
    });

    // Record the call
    const recordedCall: RecordedCall = {
      inputHash,
      input: {
        messages: options.messages.map((m) => ({
          role: m.info.role,
          parts: m.parts,
        })),
        tools: options.tools,
        systemPrompt: options.systemPrompt,
        model: options.model,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
      },
      events,
      response,
      recordedAt: new Date().toISOString(),
    };

    this.calls.push(recordedCall);

    // Write-through: persist after every call. The factory creates one adapter per session/agent, so
    // there is no single close hook to flush in; recording incrementally avoids losing cassettes.
    if (this.recordingPath) {
      try {
        this.saveRecording();
      } catch (e) {
        console.error(`[LLMRecorder] no se pudo persistir el recording: ${(e as Error).message}`);
      }
    }

    return response;
  }

  getProviderInfo() {
    return {
      ...this.realAdapter.getProviderInfo(),
      recording: true,
    };
  }

  /**
   * Get all recorded calls
   */
  getRecordedCalls(): RecordedCall[] {
    return this.calls;
  }

  /**
   * Save recordings to file
   */
  saveRecording(path?: string): void {
    const filePath = path || this.recordingPath;
    if (!filePath) {
      throw new Error('No recording path specified');
    }

    // Merge with the existing recording on disk: several adapter instances (one per session/
    // agent) write to the SAME file. Dedup by inputHash → the last recording of an input wins.
    const byHash = new Map<string, RecordedCall>();
    if (existsSync(filePath)) {
      try {
        const prev: Recording = JSON.parse(readFileSync(filePath, 'utf-8'));
        for (const c of prev.calls) byHash.set(c.inputHash, c);
      } catch {
        // partial/corrupt file → rewritten from scratch
      }
    }
    for (const c of this.calls) byHash.set(c.inputHash, c);

    const recording: Recording = {
      version: '1.0',
      calls: [...byHash.values()],
      metadata: {
        createdAt: new Date().toISOString(),
      },
    };

    // Ensure directory exists
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    writeFileSync(filePath, JSON.stringify(recording, null, 2));
  }
}

/**
 * Cap of the delay replayed between events in replay. A very low cap leaves the turn almost
 * instant and exposes a race in specs that wait for lifecycle events after sending (e.g.
 * "responde con Kimi real" waits for `queue_state:done` → the event arrives before the test
 * listens). 120ms gives margin without slowing things down noticeably: the bulk of the suite are the
 * ~47 NON-@llm specs, not these delays (the @llm ones add ~1.5 min). The real cost optimization is
 * the trigger of the E2E job (only when integrating into dev/main), not this cap. TER-553.
 */
const REPLAY_MAX_DELAY_MS = 120;

/**
 * Mock LLM Adapter - Replays recorded responses
 */
export class MockLLMAdapter implements ILLMClient {
  private recording: Recording;
  private callIndex = 0;
  private mode: 'sequential' | 'hash-match' = 'hash-match';
  private byKey = new Map<string, RecordedCall>();

  constructor(
    recordingOrPath: Recording | string,
    options?: { mode?: 'sequential' | 'hash-match' },
  ) {
    if (typeof recordingOrPath === 'string') {
      const content = readFileSync(recordingOrPath, 'utf-8');
      this.recording = JSON.parse(content);
    } else {
      this.recording = recordingOrPath;
    }

    if (options?.mode) {
      this.mode = options.mode;
    }

    const byRecency = [...this.recording.calls].sort((x, y) =>
      (x.recordedAt ?? '').localeCompare(y.recordedAt ?? ''),
    );
    for (const call of byRecency) {
      this.byKey.set(call.input?.messages ? replayKey(call.input.messages) : call.inputHash, call);
    }
  }

  async streamMessage(options: StreamMessageOptions): Promise<LLMResponse> {
    let call: RecordedCall | undefined;

    if (this.mode === 'sequential') {
      call = this.recording.calls[this.callIndex++];
    } else {
      // Hash match mode — EXACT match by input hash. NO fallback by
      // "same number of messages": that fallback returned the wrong cassette
      // SILENTLY when the input varied (channelId/timestamp/text) → misleading
      // green (one turn replayed another cassette). A replay miss must be
      // LOUD → re-record or fix the determinism. TER-563.
      const inputHash = hashInput(options);
      call = this.byKey.get(inputHash);

      if (!call) {
        const available = [...this.byKey.keys()].join(', ');
        throw new Error(
          `No recorded LLM response for input hash ${inputHash}. ` +
            `Available hashes: [${available}]. El input cambió respecto a la ` +
            `grabación (¿determinismo roto o hace falta regrabar?). ` +
            `Ver scripts/playwright-smoke/recordings/README.md.`,
        );
      }
    }

    if (!call) {
      // 'sequential' mode: the index ran past the range of recorded cassettes.
      throw new Error(
        `No recorded response found for input. ` +
          `Mode: ${this.mode}, ` +
          `Available calls: ${this.recording.calls.length}, ` +
          `Call index: ${this.callIndex}`,
      );
    }

    if (this.mode === 'hash-match') {
      const offered = new Set((options.tools ?? []).map((t) => t.name));
      const missing = [
        ...new Set(
          call.events.flatMap((e) =>
            e.type === 'tool_call' && !offered.has(e.toolCall.name) ? [e.toolCall.name] : [],
          ),
        ),
      ];
      if (missing.length > 0) {
        throw new Error(
          `Recorded LLM response for input hash ${call.inputHash} calls tools this agent does not have: ` +
            `${missing.join(', ')}. Re-record it: scripts/playwright-smoke/recordings/README.md.`,
        );
      }
    }

    // Replay events honoring the recorded rhythm and cancellation:
    // - delay capped at REPLAY_MAX_DELAY_MS: a long turn is not replayed in real time, but it
    //   does keep enough pauses for a test to see the turn "in progress" (Stop).
    // - options.signal: if the caller aborts (the user cuts the turn), we stop the stream → so
    //   the replay reproduces the cancellation of a turn in progress, not just the full response.
    for (const event of call.events) {
      if (options.signal?.aborted) break;
      if (event.delay) {
        await new Promise((r) => setTimeout(r, Math.min(event.delay, REPLAY_MAX_DELAY_MS)));
      }
      if (options.signal?.aborted) break;

      switch (event.type) {
        case 'text':
          await options.callbacks?.onText?.(event.chunk);
          break;
        case 'text_end':
          await options.callbacks?.onTextEnd?.();
          break;
        case 'tool_call':
          await options.callbacks?.onToolCall?.(event.toolCall);
          break;
      }
    }

    return call.response;
  }

  getProviderInfo() {
    return {
      name: 'MockLLM',
      model: 'mock',
      capabilities: {
        streaming: true,
        tools: true,
        thinking: false,
        vision: false,
      },
    };
  }

  /**
   * Reset call index (for sequential mode)
   */
  reset(): void {
    this.callIndex = 0;
  }
}

/**
 * Create a simple mock response inline (for simple tests)
 */
export function createSimpleMockAdapter(
  responses: {
    text?: string;
    toolCalls?: ToolCall[];
    stopReason?: LLMResponse['stopReason'];
  }[],
): MockLLMAdapter {
  const calls: RecordedCall[] = responses.map((r, i) => {
    const events: RecordedEvent[] = [];

    if (r.text) {
      // Split text into chunks for realistic streaming
      const chunks = r.text.match(/.{1,50}/g) || [r.text];
      for (const chunk of chunks) {
        events.push({ type: 'text', chunk });
      }
      events.push({ type: 'text_end' });
    }

    if (r.toolCalls) {
      for (const toolCall of r.toolCalls) {
        events.push({ type: 'tool_call', toolCall });
      }
    }

    return {
      inputHash: `mock-${i}`,
      input: { messages: [] },
      events,
      response: {
        stopReason: r.stopReason || (r.toolCalls ? 'tool_calls' : 'end_turn'),
        usage: { inputTokens: 100, outputTokens: 50 },
      },
      recordedAt: new Date().toISOString(),
    };
  });

  return new MockLLMAdapter(
    {
      version: '1.0',
      calls,
      metadata: { createdAt: new Date().toISOString() },
    },
    { mode: 'sequential' },
  );
}

/**
 * Helper to load or create a recording
 */
export function loadOrCreateRecording(path: string, realAdapter?: ILLMClient): ILLMClient {
  if (existsSync(path)) {
    console.log(`Loading recording from ${path}`);
    return new MockLLMAdapter(path);
  }

  if (!realAdapter) {
    throw new Error(`Recording not found at ${path} and no real adapter provided`);
  }

  console.log(`Recording mode: will save to ${path}`);
  return new RecordingLLMAdapter(realAdapter, path);
}
