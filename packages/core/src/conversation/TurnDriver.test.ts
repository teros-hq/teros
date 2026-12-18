/**
 * TurnDriver.runTurn tests (TER-445).
 *
 * Contract + lifecycle of the turn orchestrator against faithful boundaries:
 *  - live in-memory SessionStore (upsert semantics, snapshots at write time) so
 *    the INV-1 reconcile chain (assertInvariantINV1 → synthesizeOrphans →
 *    reload) runs REAL, not mocked;
 *  - scripted ILLMClient that drives the real streaming callbacks;
 *  - tool executor with deferred, abort-aware behaviors;
 *  - REAL StreamPublisher + REAL interrupt strategies.
 *
 * Covers: TER-386 per-turn dispatch mode, step_end break on queued messages
 * (in-flight tools always complete), emergency compaction on prompt-too-long,
 * max-steps blocking, memory hooks, and the published turn-complete payload.
 */

import { describe, expect, it } from 'bun:test';
import type { CompactionService } from '../compaction';
import type { ILLMClient, LLMResponse, StreamMessageOptions, ToolCall } from '../llm/ILLMClient';
import type { IMemoryHooks } from '../memory/IMemoryHooks';
import type { SessionStore } from '../session/SessionStore';
import type { MessageWithParts, Part, ToolPart } from '../session/types';
import { StreamPublisher } from '../streaming';
import type { StreamEvent } from '../streaming/types';
import type { ToolExecutionOptions, ToolExecutionResult } from '../tools/IToolExecutor';
import type { PromptInput } from './ConversationManager';
import { boundaryAware } from './InterruptStrategy';
import { setCompactionTruncationReporter } from './compaction-truncation-report';
import { TurnAccumulator, TurnDriver, type TurnDriverDeps } from './TurnDriver';
import { OperationTimeoutError } from '../util/operationTimeout';

const SESSION = 'session_t1';
/** Fixed epoch for the default harness clock (2024-07-03) — keeps wrapper-
 * measured latency/ttft deterministic (0) unless a test injects an advancing
 * clock. See TurnDriver's wrapper-timing fallback (TER-615 follow-up). */
const FIXED_NOW = 1_720_000_000_000;

describe('TurnDriver.runTurn — the turn ends after its completion handlers', () => {
  it('does not return until every turn-complete handler has finished', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [{ onText: ['PONG'], response: r('end_turn', 10, 2) }];
    let saved = false;
    t.publisher.onMessageComplete(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      saved = true;
    });

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(saved).toBe(true);
  });
});

describe('TurnDriver.runTurn — happy path', () => {
  it('runs a 2-step turn (tool → text) and publishes the exact turn-complete payload', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      { onText: ['fin'], response: r('end_turn', 150, 5) },
    ];

    const driver = new TurnDriver(t.deps);
    const result = await driver.runTurn(mkInput(), { signal: new AbortController().signal });

    // Two LLM calls; the second one carries the COMPLETED tool result.
    expect(t.llm.calls.length).toBe(2);
    const secondCallToolParts = t.llm.calls[1]!.messages
      .flatMap((m) => m.parts)
      .filter((p): p is ToolPart => p.type === 'tool');
    expect(secondCallToolParts.length).toBe(1);
    expect(secondCallToolParts[0]!.state.status).toBe('completed');
    expect((secondCallToolParts[0]!.state as { output?: string }).output).toBe('ok:search');

    // Tool executed exactly once with the full execution context.
    expect(t.executor.executions.length).toBe(1);
    const exec = t.executor.executions[0]!;
    expect(exec.name).toBe('search');
    expect(exec.input).toEqual({ q: 'x' });
    expect(exec.options.toolCallId).toBe('call_a');
    expect(exec.options.sessionUsageId).toBe('usage_1');
    // stepIndex is 1 for tools produced by the FIRST llm call: the driver
    // increments `step` before dispatching. tool_executions rows already
    // persist this 1-based meaning (see database.ts `(sessionUsageId,
    // stepIndex+1)`) — the 0-based wording in IToolExecutor's docstring is
    // stale, the VALUE is the contract. Do not "fix" to 0 without a data
    // migration (meaning-change bug class, CLAUDE.md global).
    expect(exec.options.stepIndex).toBe(1);
    expect(exec.options.toolCallIndex).toBe(0);
    expect(exec.options.signal).toBeInstanceOf(AbortSignal);

    // The final assistant message is the LAST step's (not the pinned turn id —
    // each step opens a fresh assistant message; the pin applies to step 0).
    expect(result.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'fin')).toBe(true);
    expect(result.info.id).not.toBe('message_turn_1');
    const step0 = t.store.partByCallId('call_a');
    expect(step0!.messageID).toBe('message_turn_1');

    // Exact turn-complete callback payload (usage accumulated across steps).
    expect(t.completions.length).toBe(1);
    const data = t.completions[0] as Record<string, unknown>;
    const breakdown = data.breakdown as { output?: number };
    expect({ ...data, timestamp: 0, breakdown: undefined, toolCalls: undefined }).toEqual({
      channelId: 'ch_1',
      messageId: result.info.id,
      agentId: 'agent_test',
      text: 'fin',
      timestamp: 0,
      toolCalls: undefined,
      usage: { inputTokens: 250, outputTokens: 15, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, usageEstimated: false },
      breakdown: undefined,
      // TER-615: responseMetadata is now the real per-turn telemetry (was
      // hardcoded undefined). The scripted LLM emits no metadata/onFinish, so
      // only finishReason is set, derived from the last step's stopReason.
      responseMetadata: { finishReason: 'end_turn' },
      sessionUsageId: 'usage_1',
    });
    expect(breakdown.output).toBe(10); // breakdown scaled on the FIRST call
    const toolCalls = data.toolCalls as Array<Record<string, unknown>>;
    expect(toolCalls.length).toBe(1);
    expect({ ...toolCalls[0], duration: 0 }).toEqual({
      toolCallId: 'call_a',
      toolName: 'search',
      input: { q: 'x' },
      status: 'completed',
      output: 'ok:search',
      error: undefined,
      duration: 0,
    });

    // Agent phase lifecycle, exact sequence. The double trailing 'idle' is
    // real: publishMessageComplete publishes idle then cleanupSession() drops
    // the dedup entry, so the belt-and-braces finally re-publishes it.
    expect(phases(t.events)).toEqual([
      'thinking',
      'executing_tool',
      'thinking',
      'streaming_text',
      'idle',
      'idle',
    ]);
  });

  it('adds cacheReadTokens into the message-complete token scalar (TER-650 merge)', async () => {
    // Adapters normalize `inputTokens` to EXCLUDE cache reads (usage-normalize), so
    // TurnDriver must add cacheReadTokens back into the headline "tokens processed"
    // scalar or the cached path (kimi/Fireworks) undercounts. Regression guard for
    // the merge that took the pre-normalization scalar. Mutation: revert
    // publishMessageComplete to `inputTokens + outputTokens` → 110 !== 140 → red.
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      {
        onText: ['resp'],
        response: {
          stopReason: 'end_turn',
          usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 30 },
        },
      },
    ];
    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const complete = t.events.find((e) => e.message.type === 'message_complete');
    expect(complete, 'se publicó message_complete').toBeTruthy();
    // 100 (input, cache-excluded) + 30 (cacheRead) + 10 (output) = 140, NOT 110.
    expect((complete?.message as { totalTokens?: number }).totalTokens).toBe(140);
  });

  it('single-step turn pins the assistant id to input.assistantTurnId', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [{ onText: ['hola!'], response: r('end_turn', 10, 2) }];
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    expect(result.info.id).toBe('message_turn_1');
  });

  it('loads a pre-existing compaction summary into sessionSummaries', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.store.summaryToReturn = 'S_PREV';
    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 2) }];
    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    expect(t.deps.sessionSummaries.get(SESSION)).toBe('S_PREV');
  });

  it('rejects with a tool-name-conflict error when two apps expose the same tool', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('appA_run'), mkTool('appA_run')];
    t.llm.scripts = [{ onText: ['x'], response: r('end_turn', 1, 1) }];
    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal }),
    ).rejects.toThrow('Tool name conflict detected');
  });
});

describe('TurnDriver — manifest concurrency (FFC-REQ-4)', () => {
  it('[FFC-AC-3] consecutive read-only calls overlap; an ask waits until the previous call finishes and the next call waits for the ask', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.concurrent.add('read_a');
    t.executor.concurrent.add('read_b');
    const readA = deferred<ToolExecutionResult>();
    const readB = deferred<ToolExecutionResult>();
    const ask = deferred<ToolExecutionResult>();
    t.executor.behave('read_a', () => readA.promise);
    t.executor.behave('read_b', () => readB.promise);
    t.executor.behave('ask', () => ask.promise);
    t.executor.behave('after', async () => ({ output: 'after', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [
          tc('call_a', 'read_a', {}),
          tc('call_b', 'read_b', {}),
          tc('call_ask', 'ask', {}),
          tc('call_after', 'after', {}),
        ],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['fin'], response: r('end_turn', 10, 1) },
    ];

    const run = new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    await until(() => t.executor.executions.length === 2);
    await sleep(20);
    expect(t.executor.executions.map((e) => e.name)).toEqual(['read_a', 'read_b']);

    readA.resolve({ output: 'a', isError: false });
    readB.resolve({ output: 'b', isError: false });
    await until(() => t.executor.executions.some((e) => e.name === 'ask'));
    await sleep(20);
    expect(t.executor.executions.map((e) => e.name)).toEqual(['read_a', 'read_b', 'ask']);

    ask.resolve({ output: 'asked', isError: false });
    await run;
    expect(t.executor.executions.map((e) => e.name)).toEqual(['read_a', 'read_b', 'ask', 'after']);
  });

  it('[FFC-AC-3] a form runs alone and the tools after it are not executed', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.concurrent.add('read_a');
    t.executor.behave('read_a', async () => ({ output: 'a', isError: false }));
    t.executor.behave('form', async () => ({
      output: 'form',
      isError: false,
      endsTurn: true,
      awaiting: 'form',
    }));
    t.executor.behave('after', async () => ({ output: 'after', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [
          tc('call_a', 'read_a', {}),
          tc('call_form', 'form', {}),
          tc('call_after', 'after', {}),
        ],
        response: r('tool_calls', 10, 1),
      },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    expect(t.executor.executions.map((e) => e.name)).toEqual(['read_a', 'form']);
  });
});

describe('TurnDriver — queued message never aborts in-flight tools', () => {
  it('the in-flight tool completes with its REAL result; the turn still breaks at step_end', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    let release!: () => void;
    t.executor.behave(
      'slow',
      () =>
        new Promise((res) => {
          release = () => res({ output: 'ok:slow', isError: false });
        }),
    );
    t.llm.scripts = [
      { toolCalls: [tc('call_s', 'slow', {})], response: r('tool_calls', 10, 1) },
    ];

    let pending = 0;
    const run = new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
      getPendingItemCount: () => pending,
    });
    await until(() => t.executor.executions.length === 1);
    pending = 1; // a queued user message lands while the tool is in flight
    release(); // the tool settles on its own — nothing aborted it

    const result = await run;

    // Only ONE LLM call — the turn was cut short at step_end.
    expect(t.llm.calls.length).toBe(1);
    // The in-flight tool kept its REAL result — no synthesized cancellation.
    const part = t.store.partByCallId('call_s')!;
    expect(part.state.status).toBe('completed');
    expect((part.state as { output?: string }).output).toBe('ok:slow');
    // The interrupted turn resolves with the step's assistant message, not undefined:
    // ChannelWorker.item.resolve(result) feeds awaitCompletion() → markUserMessageDone(assistantId).
    expect(result).toBeDefined();
    expect(result.info.id).toBe('message_turn_1');
    // Cleanup ran on this exit path too.
    expect(phases(t.events).at(-1)).toBe('idle');
  }, 10000);

  // Contract change (2026-10-29 regression fix): the not-yet-started sibling is
  // now SKIPPED when a user message is queued — it used to run to completion,
  // which made the queued message wait for every sibling of the step (the
  // regression Pablo reported: multi-minute steps → minutes of queue wait).
  // The in-flight tool still completes with its REAL result (TER-445 core
  // guarantee); the sibling gets a synthesized Skipped result (INV-1 holds) and
  // the turn breaks at step_end so the message enters the next turn.
  it('sequential: the in-flight tool completes with its REAL result; the not-yet-started sibling is Skipped so the queued message enters now', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    let release!: () => void;
    t.executor.behave(
      'slow',
      () =>
        new Promise((res) => {
          release = () => res({ output: 'ok:slow', isError: false });
        }),
    );
    t.executor.behave('after', async () => ({ output: 'ok:after', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [tc('call_s', 'slow', {}), tc('call_a', 'after', {})],
        response: r('tool_calls', 10, 1),
      },
    ];

    let pending = 0;
    const run = new TurnDriver(t.deps).runTurn(mkInput({ toolExecutionMode: 'sequential' }), {
      signal: new AbortController().signal,
      getPendingItemCount: () => pending,
    });
    await until(() => t.executor.executions.length === 1);
    pending = 1;
    release();
    await run;

    // Only the in-flight tool reached the executor — the sibling was skipped.
    expect(t.executor.executions.map((e) => e.name)).toEqual(['slow']);
    // The in-flight tool kept its REAL result — nothing was aborted (TER-445).
    const slowPart = t.store.partByCallId('call_s')!;
    expect(slowPart.state.status).toBe('completed');
    expect((slowPart.state as { output?: string }).output).toBe('ok:slow');
    // The sibling holds INV-1 with a synthesized Skipped result.
    const afterPart = t.store.partByCallId('call_a')!;
    expect(afterPart.state.status).toBe('completed');
    expect((afterPart.state as { output?: string }).output).toContain('Skipped');
    // Still only one LLM call — the queued message cut the turn at step_end.
    expect(t.llm.calls.length).toBe(1);
  }, 10000);

  // Regression (2026-10-29, Pablo report): a message queued while a LONG step
  // was running waited for every sibling tool of the step (multi-minute
  // remote-raw/bash steps → p90 76s, outliers 419s) because the queue check
  // only ran at step_end. Now the queue is consulted after EVERY tool settles:
  // the not-yet-started siblings are skipped (Skipped, INV-1) and the turn
  // breaks at the step end — the queued message enters the next turn without
  // waiting for the rest of the step. The in-flight tool keeps its real result.
  it('sequential: a message queued mid-step skips the REMAINING sibling tools (mid-turn entry without waiting for the whole step)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    // slow = the multi-minute tool in flight when the user's message lands.
    // after1/after2 = the siblings that would have kept the step (and the
    // queued message) waiting under the old step_end-only check.
    let release!: () => void;
    t.executor.behave(
      'slow',
      () =>
        new Promise((res) => {
          release = () => res({ output: 'ok:slow', isError: false });
        }),
    );
    t.executor.behave('after1', async () => ({ output: 'ok:after1', isError: false }));
    t.executor.behave('after2', async () => ({ output: 'ok:after2', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [
          tc('call_s', 'slow', {}),
          tc('call_a1', 'after1', {}),
          tc('call_a2', 'after2', {}),
        ],
        response: r('tool_calls', 10, 1),
      },
    ];

    let pending = 0;
    const run = new TurnDriver(t.deps).runTurn(mkInput({ toolExecutionMode: 'sequential' }), {
      signal: new AbortController().signal,
      getPendingItemCount: () => pending,
    });
    await until(() => t.executor.executions.length === 1);
    // The user's message lands while `slow` is still in flight.
    pending = 1;
    release(); // `slow` settles — the per-tool check sees the queue NOW

    const result = await run;

    // Only the in-flight tool executed; the two siblings were skipped, not run.
    expect(t.executor.executions.map((e) => e.name)).toEqual(['slow']);
    // The in-flight tool kept its REAL result — nothing was aborted.
    const slowPart = t.store.partByCallId('call_s')!;
    expect(slowPart.state.status).toBe('completed');
    expect((slowPart.state as { output?: string }).output).toBe('ok:slow');
    // The skipped siblings hold INV-1: a tool_result exists, marked Skipped.
    for (const callId of ['call_a1', 'call_a2']) {
      const part = t.store.partByCallId(callId)!;
      expect(part.state.status).toBe('completed');
      expect((part.state as { output?: string }).output).toContain('Skipped');
    }
    // Only one LLM call — the turn was cut so the queued message enters the
    // next turn immediately instead of waiting for after1/after2.
    expect(t.llm.calls.length).toBe(1);
    // The interrupted turn resolves with the step's assistant message.
    expect(result).toBeDefined();
    expect(phases(t.events).at(-1)).toBe('idle');
  }, 10000);

  // The per-tool check must NOT fire when a permission/form marker is pending
  // (PERMB-REQ-1): the step is already ending for the user's answer and every
  // ask of the batch must register before the turn ends.
  it('sequential: a pending permission marker beats the queue check — remaining tools still dispatch (PERMB-REQ-1)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    // ask = returns the endsTurn permission marker; after = a sibling that
    // must still run so its own ask registers (PERMB-REQ-1 semantics).
    t.executor.behave('ask', async () => ({
      output: JSON.stringify({ status: 'permission_requested', instruction: 'end your turn' }),
      isError: false,
      endsTurn: true,
      awaiting: 'permission' as const,
    }));
    t.executor.behave('after', async () => ({ output: 'ok:after', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [tc('call_ask', 'ask', {}), tc('call_a', 'after', {})],
        response: r('tool_calls', 10, 1),
      },
    ];

    let pending = 1; // a user message is queued the whole time
    const run = new TurnDriver(t.deps).runTurn(mkInput({ toolExecutionMode: 'sequential' }), {
      signal: new AbortController().signal,
      getPendingItemCount: () => pending,
    });
    await run;

    // BOTH tools dispatched: the permission marker did not skip its sibling
    // (PERMB-REQ-1) — the queue check must not preempt the batch either.
    expect(t.executor.executions.map((e) => e.name)).toEqual(['ask', 'after']);
    expect(t.llm.calls.length).toBe(1);
    // turnEndRequested ended the turn deterministically.
    expect(phases(t.events).at(-1)).toBe('idle');
  }, 10000);
});

describe('TurnDriver — post-dispatch callback flush (anti TER-42)', () => {
  it('awaits in-flight tool_complete callbacks before the next LLM step', async () => {
    // Survivor hunt T14: without the post-dispatch flushCallbacks() the next
    // LLM call races ahead of the async tool_complete handlers (the exact
    // TER-42 signature: backend broadcast lands after the turn moved on).
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    const order: string[] = [];
    t.publisher.onStream(async (ev) => {
      if (ev.message.type === 'tool_complete') {
        await sleep(10); // a slow downstream handler (DB save + WS broadcast)
        order.push('tool_complete:settled');
      }
    });
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['fin'], response: r('end_turn', 10, 1) },
    ];
    const orig = t.llm.streamMessage.bind(t.llm);
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = async (
      opts: StreamMessageOptions,
    ) => {
      order.push(`llm-call-${t.llm.calls.length + 1}:start`);
      return orig(opts);
    };

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(order).toEqual(['llm-call-1:start', 'tool_complete:settled', 'llm-call-2:start']);
  });
});

describe('TurnDriver — lock aborted before dispatch (TER-445 fix)', () => {
  it('a lock aborted in the stream→dispatch window synthesizes cancellation WITHOUT executing', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'NO-ABORT-LEAK', isError: false }));
    const ac = new AbortController();
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { throws: new Error('Request aborted') }, // the real adapter would reject on the aborted signal
    ];
    // Abort lands AFTER the LLM stream resolves but BEFORE tools dispatch.
    t.llm.afterCall = () => ac.abort();

    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), { signal: ac.signal }),
    ).rejects.toThrow('Request aborted');

    // The tool never reached the executor…
    expect(t.executor.executions).toEqual([]);
    // …and its tool_result was synthesized with the exact turn-abort message.
    const part = t.store.partByCallId('call_1')!;
    expect(part.state.status).toBe('error');
    expect((part.state as { error?: string }).error).toBe(
      'Tool execution cancelled: turn aborted.',
    );
  });
});

describe('TurnDriver — isPromptTooLongError matcher (each branch alone)', () => {
  const driver = () => new TurnDriver(mkDeps().deps) as unknown as {
    isPromptTooLongError(e: unknown): boolean;
  };
  const CASES: Array<[string, unknown, boolean]> = [
    ['context flag', { message: 'x', context: { isContextLengthError: true } }, true],
    ['prompt is too long', new Error('prompt is too long.'), true],
    ['tokens >', new Error('input length 250000 tokens > limit'), true],
    ['maximum', new Error('exceeds the model maximum'), true],
    ['context_length', new Error('error code: context_length_exceeded'), true],
    ['too long', new Error('input is too long for this model'), true],
    ['413', new Error('HTTP 413 Payload Too Large'), true],
    [
      'rawError + 400 + provider error',
      { message: 'Provider returned error (400)', context: { rawError: '...' } },
      true,
    ],
    ['unrelated error', new Error('rate limited, retry later'), false],
    ['400 without rawError context', { message: 'Provider returned error (400)' }, false],
    ['empty message', new Error(''), false],
  ];
  for (const [name, err, expected] of CASES) {
    it(`${name} → ${expected}`, () => {
      expect(driver().isPromptTooLongError(err)).toBe(expected);
    });
  }
});

describe('TurnDriver — max steps', () => {
  it('blocks tool execution once maxSteps is reached and clears the flag on exit (board agent)', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('search'), mkTool('board-runner_add-progress-note')];
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // Step 0 executed normally; step 1's tool was BLOCKED (never reached executor).
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1']);
    const blocked = t.store.partByCallId('call_2')!;
    expect(blocked.state.status).toBe('error');
    expect((blocked.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You have reached the execution limit. Call add-progress-note now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
    // finally cleanup: the next turn must NOT inherit the stale flag.
    expect(t.deps.maxStepsReached.size).toBe(0);
  });

  it('blocks tool execution with conversational message when agent has no board tools', async () => {
    const t = mkDeps({ maxSteps: 1 });
    t.store.seedUserMessage('message_u01', 'hola');
    // No add-progress-note in the tool list → conversational agent
    t.executor.tools = [mkTool('search'), mkTool('alpha')];
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // Step 0 executed normally; step 1's tool was BLOCKED (never reached executor).
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1']);
    const blocked = t.store.partByCallId('call_2')!;
    expect(blocked.state.status).toBe('error');
    expect((blocked.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You have reached the execution limit for this turn. Give the user a status update — what you accomplished, what remains — and wait for their instructions. Do not call any more tools. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
    // finally cleanup: the next turn must NOT inherit the stale flag.
    expect(t.deps.maxStepsReached.size).toBe(0);
  });

  // ---- maxSteps + tool-execution proxy (bug fix) ----

  it('proxied progress note passes the maxSteps block (tool=execute-tool, input.tool=add-progress-note)', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    // The executor receives 'execute-tool' as the tool name (proxy mode).
    // It must still execute because input.tool is 'add-progress-note'.
    t.executor.behave('execute-tool', async () => ({ output: 'note saved', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // Step 1: maxSteps reached, agent calls execute-tool with add-progress-note
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'board-runner', tool: 'add-progress-note', input: { taskId: 't1', text: 'progress' } })],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // Step 0: search executed normally.
    // Step 1: execute-tool with add-progress-note should have been ALLOWED through the block.
    const proxiedExec = t.executor.executions.find((e) => e.options.toolCallId === 'call_2');
    expect(proxiedExec).toBeDefined();
    expect(proxiedExec!.name).toBe('execute-tool');
    // The blocked tool from step 1 (search) was NOT executed.
    // Wait — search was step 0. Let's verify call_2 was not blocked.
    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('completed');
    expect((part2.state as { output?: string }).output).toBe('note saved');
  });

  it('successful proxied progress note sets the step reset (stepResetRequested)', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('execute-tool', async () => ({ output: 'note saved', isError: false }));
    // Also need a behavior for the tool that runs AFTER the reset
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // Step 1: maxSteps reached, proxied progress note → should reset
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'board-runner', tool: 'add-progress-note', input: { taskId: 't1', text: 'progress' } })],
        response: r('tool_calls', 10, 1),
      },
      // After reset, agent can continue with a real tool call
      { toolCalls: [tc('call_3', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // The proxied progress note (call_2) executed successfully
    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('completed');
    // After the reset, the agent got a fresh batch of steps — call_3 (search) also executed
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
    expect((part3.state as { output?: string }).output).toBe('ok:search');
    // The step reset was requested and then consumed (cleared by the finally block)
    expect(t.deps.stepResetRequested.size).toBe(0);
  });

  it('discovery meta-tools (list-installed-apps, list-app-tools) pass the maxSteps block', async () => {
    const t = mkDeps({ maxSteps: 1 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('list-installed-apps', async () => ({ output: '{"apps":[]}', isError: false }));
    t.executor.behave('list-app-tools', async () => ({ output: '{"tools":[]}', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // Step 1: maxSteps reached, agent calls discovery meta-tools
      {
        toolCalls: [
          tc('call_2', 'list-installed-apps', {}),
          tc('call_3', 'list-app-tools', { app: 'some-app' }),
        ],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // Both discovery meta-tools executed despite maxSteps being reached
    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('completed');
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
  });

  it('non-note proxied calls are still blocked by maxSteps (no regression of the safety valve)', async () => {
    const t = mkDeps({ maxSteps: 1 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('execute-tool', async () => ({ output: 'should not run', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // Step 1: maxSteps reached, agent calls execute-tool with a NON-note tool
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'some-host-app', tool: 'bash', input: { command: 'ls' } })],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // The non-note proxied call was BLOCKED — never reached the executor
    const blockedExec = t.executor.executions.find((e) => e.options.toolCallId === 'call_2');
    expect(blockedExec).toBeUndefined();
    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('error');
    expect((part2.state as { error?: string }).error).toContain('Tool execution blocked');
  });

  // ---- To Do app: add-log-entry is a progress-note tool (TODOAP-REQ-19) ----

  it('[TODOAP-AC-24] with To Do tools the block message names set-state + add-log-entry; set-state passes WITHOUT reset; add-log-entry passes and resets', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('search'), mkTool('todo-list_set-state'), mkTool('todo-list_add-log-entry')];
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.executor.behave('todo-list_set-state', async () => ({ output: 'ok:state', isError: false }));
    t.executor.behave('todo-list_add-log-entry', async () => ({ output: 'logged', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: search is blocked — the message must NAME the
      // reporting tools (set-state + add-log-entry), not a vague status update
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      // set-state passes the block (task-completion tool) — WITHOUT reset
      { toolCalls: [tc('call_3', 'todo-list_set-state', {})], response: r('tool_calls', 10, 1) },
      // no reset happened: search is still blocked right after
      { toolCalls: [tc('call_4', 'search', {})], response: r('tool_calls', 10, 1) },
      // add-log-entry passes the block and resets the counter
      { toolCalls: [tc('call_5', 'todo-list_add-log-entry', { text: 'half done' })], response: r('tool_calls', 10, 1) },
      // fresh batch of steps: search runs again
      { toolCalls: [tc('call_6', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('error');
    expect((part2.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You\'ve reached the step limit without finishing. Call add-log-entry now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Only if the work is actually complete: move to review with set-state. If you need something from the operator: set-state blocked with your question. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
    // set-state passed the block (task-completion tool)…
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
    expect((part3.state as { output?: string }).output).toBe('ok:state');
    // …but did NOT reset the counter: search is still blocked right after
    const part4 = t.store.partByCallId('call_4')!;
    expect(part4.state.status).toBe('error');
    // add-log-entry passed and reset the counter
    const part5 = t.store.partByCallId('call_5')!;
    expect(part5.state.status).toBe('completed');
    // fresh batch of steps: search executes again
    const part6 = t.store.partByCallId('call_6')!;
    expect(part6.state.status).toBe('completed');
    expect((part6.state as { output?: string }).output).toBe('ok:search');
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1', 'call_3', 'call_5', 'call_6']);
  });

  it('[TODOAP-AC-24] a proxied add-log-entry (execute-tool, input.tool=add-log-entry) passes the block and resets the counter', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('execute-tool', async () => ({ output: 'logged', isError: false }));
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'todo-list', tool: 'add-log-entry', input: { nodeId: 'n1', text: 'progress' } })],
        response: r('tool_calls', 10, 1),
      },
      { toolCalls: [tc('call_3', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.store.partByCallId('call_2')!.state.status).toBe('completed');
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
    expect((part3.state as { output?: string }).output).toBe('ok:search');
    expect(t.deps.stepResetRequested.size).toBe(0);
  });

  // ---- flat tool-call format: names sanitized to underscores (bug 2026-10-30) ----
  // With tools.flat-toolcalls enabled, the runner's tools are exposed as
  // todo_list_add_log_entry (hyphens → underscores, agent-proxy-flat-tools.ts).
  // The hyphen-only matcher missed it: at the step limit the note was blocked
  // AND the block message fell back to the conversational variant — the agent
  // never learned about the reset valve. Both must now work.

  it('[FLAT-BUG-2026-10-30] a flat-format add_log_entry passes the maxSteps block, resets the counter, and the block message names it', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('search'), mkTool('todo_list_set_state'), mkTool('todo_list_add_log_entry')];
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.executor.behave('todo_list_set_state', async () => ({ output: 'ok:state', isError: false }));
    t.executor.behave('todo_list_add_log_entry', async () => ({ output: 'logged', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: search blocked — the message must name the runner
      // tools (set-state + add-log-entry), NOT the conversational fallback,
      // and it must detect them in the FLAT (underscore) format
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      // flat add_log_entry passes the block and resets the counter
      { toolCalls: [tc('call_3', 'todo_list_add_log_entry', { text: 'half done' })], response: r('tool_calls', 10, 1) },
      // fresh batch of steps: search runs again
      { toolCalls: [tc('call_4', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('error');
    expect((part2.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You\'ve reached the step limit without finishing. Call add-log-entry now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Only if the work is actually complete: move to review with set-state. If you need something from the operator: set-state blocked with your question. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
    const part4 = t.store.partByCallId('call_4')!;
    expect(part4.state.status).toBe('completed');
    expect((part4.state as { output?: string }).output).toBe('ok:search');
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1', 'call_3', 'call_4']);
  });

  it('[FLAT-BUG-2026-10-30] a flat-format set_progress also passes the block and resets (set-progress decision)', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('search'), mkTool('todo_list_set_progress')];
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.executor.behave('todo_list_set_progress', async () => ({ output: 'ok:progress', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: search blocked
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      // flat set_progress passes the block and resets the counter
      { toolCalls: [tc('call_3', 'todo_list_set_progress', { progress: 60 })], response: r('tool_calls', 10, 1) },
      // fresh batch of steps: search runs again
      { toolCalls: [tc('call_4', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.store.partByCallId('call_2')!.state.status).toBe('error');
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
    expect((part3.state as { output?: string }).output).toBe('ok:progress');
    const part4 = t.store.partByCallId('call_4')!;
    expect(part4.state.status).toBe('completed');
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1', 'call_3', 'call_4']);
  });

  it('[FLAT-BUG-2026-10-30] a flat-format board runner add_progress_note passes the block and resets (boards parity)', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('board_runner_move_task'), mkTool('board_runner_add_progress_note')];
    t.executor.behave('board_runner_move_task', async () => ({ output: 'ok:move', isError: false }));
    t.executor.behave('board_runner_add_progress_note', async () => ({ output: 'noted', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'board_runner_move_task', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: move_task blocked, message names add-progress-note
      { toolCalls: [tc('call_2', 'board_runner_move_task', {})], response: r('tool_calls', 10, 1) },
      // flat add_progress_note passes and resets
      { toolCalls: [tc('call_3', 'board_runner_add_progress_note', { taskId: 't1', text: 'progress' })], response: r('tool_calls', 10, 1) },
      // fresh batch of steps: move_task runs again
      { toolCalls: [tc('call_4', 'board_runner_move_task', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const part2 = t.store.partByCallId('call_2')!;
    expect(part2.state.status).toBe('error');
    expect((part2.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You have reached the execution limit. Call add-progress-note now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
    expect(t.store.partByCallId('call_3')!.state.status).toBe('completed');
    expect(t.store.partByCallId('call_4')!.state.status).toBe('completed');
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1', 'call_3', 'call_4']);
  });

  it('discovery-only round-trips do not increment the step counter', async () => {
    // maxSteps=2: without the fix, the discovery round-trip at step 1 would
    // consume the budget (step → 2), and the subsequent real work at step 2
    // would be blocked. With the fix, discovery rolls back the step so the
    // real work runs at step 1 (step → 2 after), fitting within the budget.
    const t = mkDeps({ maxSteps: 2 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('list-installed-apps', async () => ({ output: '{"apps":[]}', isError: false }));
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      // Step 0: real work (search) → step becomes 1
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // Step 1: discovery only (list-installed-apps) → step becomes 2, then
      // rolled back to 1 (discovery-only round-trip doesn't count)
      { toolCalls: [tc('call_2', 'list-installed-apps', {})], response: r('tool_calls', 10, 1) },
      // Step 1 (again, because discovery didn't count): real work (search)
      // → step becomes 2. Without the fix this would be step 2 >= maxSteps 2 → BLOCKED.
      { toolCalls: [tc('call_3', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // All 3 tool calls executed: the discovery round-trip (call_2) didn't
    // consume a step, so the agent had enough budget for call_3.
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual([
      'call_1', 'call_2', 'call_3',
    ]);
    // call_3 was NOT blocked (would be blocked without the fix at step 2 >= maxSteps 2)
    const part3 = t.store.partByCallId('call_3')!;
    expect(part3.state.status).toBe('completed');
  });

  // ---- 2026-11-02: the block message names the reporting tools (Pablo) ----
  // The runner at the execution limit must be told HOW to report on the task
  // (set-output + set-state + add-log-entry), not just "give the user a
  // status update" — and those reporting tools must pass the block so the
  // report is actually persisted.

  it('[2026-11-02] a full To Do runner toolset gets a block message naming set-output + set-state + add-log-entry', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [
      mkTool('search'),
      mkTool('todo-list_set-output'),
      mkTool('todo-list_set-state'),
      mkTool('todo-list_add-log-entry'),
    ];
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const blocked = t.store.partByCallId('call_2')!;
    expect(blocked.state.status).toBe('error');
    expect((blocked.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You\'ve reached the step limit without finishing. Call add-log-entry now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Only if the work is actually complete: deliver with set-output and move to review with set-state. If you need something from the operator: set-state blocked with your question. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
  });

  it('[2026-11-02] a proxied set-output (execute-tool, input.tool=set-output) passes the block WITHOUT resetting the counter', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('execute-tool', async () => ({ output: 'output delivered', isError: false }));
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: a proxied set-output must pass (task-completion tool)
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'todo-list', tool: 'set-output', input: { nodeId: 'n1', output: { format: 'markdown' } } })],
        response: r('tool_calls', 10, 1),
      },
      // no reset: search is still blocked right after
      { toolCalls: [tc('call_3', 'search', {})], response: r('tool_calls', 10, 1) },
      // a proxied add-log-entry passes AND resets
      {
        toolCalls: [tc('call_4', 'execute-tool', { app: 'todo-list', tool: 'add-log-entry', input: { nodeId: 'n1', text: 'progress' } })],
        response: r('tool_calls', 10, 1),
      },
      // fresh batch of steps: search runs again
      { toolCalls: [tc('call_5', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // set-output passed the block…
    expect(t.store.partByCallId('call_2')!.state.status).toBe('completed');
    // …but did NOT reset: search still blocked
    expect(t.store.partByCallId('call_3')!.state.status).toBe('error');
    // add-log-entry passed and reset
    expect(t.store.partByCallId('call_4')!.state.status).toBe('completed');
    // fresh batch: search executes
    expect(t.store.partByCallId('call_5')!.state.status).toBe('completed');
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1', 'call_2', 'call_4', 'call_5']);
  });

  it('[2026-11-02] proxy mode: getAllToolNames() supplies the inventory getTools() hides, so the block message names the runner tools', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    // Proxy mode: the LLM-facing toolset is ONLY the meta-tools — the runner's
    // real tools are executable behind execute-tool but hidden from getTools().
    // Before the fix the block message fell back to the conversational
    // variant; getAllToolNames() must close that gap.
    t.executor.tools = [mkTool('execute-tool'), mkTool('list-installed-apps'), mkTool('list-app-tools')];
    t.executor.allToolNames = [
      'todo-list_set-output',
      'todo-list_set-state',
      'todo-list_add-log-entry',
      'todo-list_get-node',
    ];
    t.executor.behave('execute-tool', async () => ({ output: 'ok', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'execute-tool', { app: 'todo-list', tool: 'get-node', input: {} })], response: r('tool_calls', 10, 1) },
      // maxSteps reached: a proxied get-node is blocked (not a reporting tool)
      { toolCalls: [tc('call_2', 'execute-tool', { app: 'todo-list', tool: 'get-node', input: {} })], response: r('tool_calls', 10, 1) },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const blocked = t.store.partByCallId('call_2')!;
    expect(blocked.state.status).toBe('error');
    expect((blocked.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You\'ve reached the step limit without finishing. Call add-log-entry now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Only if the work is actually complete: deliver with set-output and move to review with set-state. If you need something from the operator: set-state blocked with your question. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
  });

  // ---- A turn that keeps calling tools at the limit ends (TODOAP-REQ-42) ----

  it('[TODOAP-AC-59] ends the turn with an error after 5 responses at the limit, and its usage is published', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('search'), mkTool('todo-list_add-log-entry'), mkTool('todo-list_set-state')];
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    // The note of the real loop: an invented id, so it fails and resets nothing.
    t.executor.behave('todo-list_add-log-entry', async () => ({ output: 'Node not found', isError: true }));
    t.llm.scripts = [
      { toolCalls: [tc('call_0', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_1', 'todo-list_add-log-entry', { nodeId: 'invented' })], response: r('tool_calls', 10, 1) },
      // Several calls in one response count once: the agent read the notice once.
      { toolCalls: [tc('call_2', 'search', {}), tc('call_2b', 'search', {})], response: r('tool_calls', 10, 1) },
      ...[3, 4, 5, 6, 7].map((n) => ({ toolCalls: [tc(`call_${n}`, 'search', {})], response: r('tool_calls', 10, 1) })),
    ];

    const turn = new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    await expect(turn).rejects.toThrow('Step limit exceeded: 1 steps used and 5 more responses');

    expect(t.llm.calls.length).toBe(6);
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_0', 'call_1']);
    const last = t.store.partByCallId('call_5')!;
    expect((last.state as { error?: string }).error).toContain('blocked response 5 of 5');
    expect((last.state as { error?: string }).error).toContain('Call add-log-entry now for this task (id "tn_1")');
    expect(t.completions.length).toBe(1);
    expect(t.deps.maxStepsReached.size).toBe(0);
  });

  it('[TODOAP-AC-59] a progress note starts the count again', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    t.executor.behave('todo-list_add-log-entry', async () => ({ output: 'saved', isError: false }));
    const blockedFour = (from: number) =>
      [0, 1, 2, 3].map((n) => ({ toolCalls: [tc(`call_${from + n}`, 'search', {})], response: r('tool_calls', 10, 1) }));
    t.llm.scripts = [
      { toolCalls: [tc('call_0', 'search', {})], response: r('tool_calls', 10, 1) },
      ...blockedFour(1),
      { toolCalls: [tc('call_note', 'todo-list_add-log-entry', { nodeId: 'tn_1' })], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_again', 'search', {})], response: r('tool_calls', 10, 1) },
      ...blockedFour(10),
      { onText: ['done'], response: r('end_turn', 10, 1) },
    ];
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    expect(result.parts.some((p) => p.type === 'text')).toBe(true);
    expect(t.store.partByCallId('call_again')!.state.status).toBe('completed');
  });

  // ---- An ordinary conversation is never a task run (TODOAP-REQ-19) ----

  const CONVERSATIONAL_BLOCK =
    'Tool execution blocked: maximum steps (1) reached. You have reached the execution limit for this turn. Give the user a status update — what you accomplished, what remains — and wait for their instructions. Do not call any more tools.';

  it('[TODOAP-AC-54] in an ordinary conversation an agent with add-log-entry, set-output and set-state gets the conversational block message; those tools are blocked and nothing resets the counter', async () => {
    let lookups = 0;
    const t = mkDeps({
      maxSteps: 1,
      taskOf: async () => {
        lookups += 1;
        return null;
      },
    });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [
      mkTool('search'),
      mkTool('todo-list_set-output'),
      mkTool('todo-list_set-state'),
      mkTool('todo-list_add-log-entry'),
    ];
    for (const name of ['search', 'todo-list_set-output', 'todo-list_set-state', 'todo-list_add-log-entry']) {
      t.executor.behave(name, async () => ({ output: `ok:${name}`, isError: false }));
    }
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      // maxSteps reached: every tool below is blocked with the conversational message
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_3', 'todo-list_add-log-entry', { text: 'half done' })], response: r('tool_calls', 10, 1) },
      // no reset happened: search is still blocked right after the note
      { toolCalls: [tc('call_4', 'search', {})], response: r('tool_calls', 10, 1) },
      {
        toolCalls: [tc('call_5', 'todo-list_set-output', {}), tc('call_6', 'todo-list_set-state', {})],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['this is where I am'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    for (const callId of ['call_2', 'call_3', 'call_4', 'call_5', 'call_6']) {
      const part = t.store.partByCallId(callId)!;
      expect(part.state.status).toBe('error');
      expect((part.state as { error?: string }).error).toStartWith(CONVERSATIONAL_BLOCK);
    }
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1']);
    // Resolved once for the turn, not per blocked tool call.
    expect(lookups).toBe(1);
  });

  it('[TODOAP-AC-54] in an ordinary conversation a proxied add-log-entry or set-output (execute-tool) is blocked and does not reset the counter', async () => {
    const t = mkDeps({ maxSteps: 1 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [mkTool('execute-tool')];
    t.executor.allToolNames = ['todo-list_set-output', 'todo-list_set-state', 'todo-list_add-log-entry'];
    t.executor.behave('execute-tool', async () => ({ output: 'ok', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'execute-tool', { app: 'x', tool: 'search', input: {} })], response: r('tool_calls', 10, 1) },
      {
        toolCalls: [tc('call_2', 'execute-tool', { app: 'todo-list', tool: 'add-log-entry', input: { nodeId: 'n1', text: 'progress' } })],
        response: r('tool_calls', 10, 1),
      },
      {
        toolCalls: [tc('call_3', 'execute-tool', { app: 'todo-list', tool: 'set-output', input: { nodeId: 'n1' } })],
        response: r('tool_calls', 10, 1),
      },
      { toolCalls: [tc('call_4', 'execute-tool', { app: 'x', tool: 'search', input: {} })], response: r('tool_calls', 10, 1) },
      { onText: ['this is where I am'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    for (const callId of ['call_2', 'call_3', 'call_4']) {
      const part = t.store.partByCallId(callId)!;
      expect(part.state.status).toBe('error');
      expect((part.state as { error?: string }).error).toStartWith(CONVERSATIONAL_BLOCK);
    }
    expect(t.executor.executions.map((e) => e.options.toolCallId)).toEqual(['call_1']);
  });

  it('[2026-11-02] a board runner toolset gets a block message naming complete-my-task + block-my-task + add-progress-note', async () => {
    const t = mkDeps({ maxSteps: 1, taskOf: async () => ({ id: 'tn_1' }) });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.tools = [
      mkTool('search'),
      mkTool('board-runner_complete-my-task'),
      mkTool('board-runner_block-my-task'),
      mkTool('board-runner_add-progress-note'),
    ];
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { toolCalls: [tc('call_2', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['me detengo'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const blocked = t.store.partByCallId('call_2')!;
    expect(blocked.state.status).toBe('error');
    expect((blocked.state as { error?: string }).error).toBe(
      'Tool execution blocked: maximum steps (1) reached. You\'ve reached the step limit without finishing. Call add-progress-note now for this task (id "tn_1") with what you accomplished and what remains — this resets your execution counter so you can continue working. Only if the work is actually complete: deliver the output and move the task to review with complete-my-task. If you need something from the operator: block-my-task with your question. Every other tool is blocked, also the ones that look the task up. This is blocked response 1 of 5: at the last one the turn ends with an error.',
    );
  });
});

describe('TurnDriver — emergency compaction (prompt too long)', () => {
  it('compacts, persists the summary, reloads, and retries the LLM call', async () => {
    const t = mkDeps();
    seedMany(t.store, 12);
    const compaction = mkCompaction({
      success: true,
      summary: 'RESUMEN-EMERGENCIA',
      messagesCompacted: 2,
      tokensBefore: 1000,
      tokensAfter: 100,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [
      { throws: new Error('prompt is too long.') },
      { onText: ['recuperado'], response: r('end_turn', 10, 1) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    expect(t.llm.calls.length).toBe(2);
    expect(compaction.compactCalls.length).toBe(1);
    // Summary persisted with the exact compacted ids (the first 2 messages).
    expect(t.store.compactionUpdates).toEqual([
      [SESSION, 'RESUMEN-EMERGENCIA', ['message_u01', 'message_u02']],
    ]);
    expect(t.deps.sessionSummaries.get(SESSION)).toBe('RESUMEN-EMERGENCIA');
    // Retry uses the RELOADED window: −2 compacted, +2 synthetic summary PAIR
    // (buildPrompt injects the summary as a user+assistant synthetic exchange)
    // and +1 because the reload now sees the in-flight assistant skeleton that
    // processor.next() persisted before the failing LLM call.
    expect(t.llm.calls[1]!.messages.length).toBe(t.llm.calls[0]!.messages.length + 1);
    expect(JSON.stringify(t.llm.calls[1]!.messages)).toContain('RESUMEN-EMERGENCIA');
    expect(result.parts.some((p) => p.type === 'text')).toBe(true);
  });

  it('[TLANE-AC-5] forwards the turn lane to every LLM request and to the compaction summary', async () => {
    const t = mkDeps();
    seedMany(t.store, 12);
    const compaction = mkCompaction({
      success: true,
      summary: 'RESUMEN',
      messagesCompacted: 2,
      tokensBefore: 1000,
      tokensAfter: 100,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [
      { throws: new Error('prompt is too long.') },
      { onText: ['ok'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn({ ...mkInput(), lane: 'background' }, {
      signal: new AbortController().signal,
    });

    expect(t.llm.calls.map((c) => c.lane)).toEqual(['background', 'background']);
    expect(compaction.compactOpts[0]?.lane).toBe('background');
  });

  it('[TPROV-AC-10] falls back to aggressive truncation when compaction fails (keeps last 10, no summary) and reports it', async () => {
    const t = mkDeps();
    seedMany(t.store, 12);
    const compaction = mkCompaction({
      success: false,
      error: 'compactor down',
      messagesCompacted: 0,
      tokensBefore: 0,
      tokensAfter: 0,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [
      { throws: new Error('request failed: context_length_exceeded') },
      { onText: ['recuperado'], response: r('end_turn', 10, 1) },
    ];

    const reports: Array<{ channelId: string; reason: string; messagesBefore: number; messagesAfter: number }> = [];
    setCompactionTruncationReporter((notice) => {
      reports.push(notice);
    });
    try {
      await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    } finally {
      setCompactionTruncationReporter(null);
    }

    expect(t.llm.calls.length).toBe(2);
    // 12 messages → slice(-max(floor(12*0.3),10)) = last 10 → exactly 2 fewer.
    expect(t.llm.calls[1]!.messages.length).toBe(t.llm.calls[0]!.messages.length - 2);
    expect(reports).toEqual([
      expect.objectContaining({
        channelId: 'ch_1',
        reason: 'error',
        messagesBefore: 12,
        messagesAfter: 10,
      }),
    ]);
    // No summary persisted on the truncation path.
    expect(t.store.compactionUpdates).toEqual([]);
    expect(t.deps.sessionSummaries.has(SESSION)).toBe(false);
  });

  it('rethrows non-context-length errors without retrying (and still cleans up)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    const compaction = mkCompaction({
      success: true,
      summary: 'X',
      messagesCompacted: 1,
      tokensBefore: 1,
      tokensAfter: 1,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [{ throws: new Error('rate limited, retry later') }];

    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal }),
    ).rejects.toThrow('rate limited, retry later');
    expect(t.llm.calls.length).toBe(1);
    expect(compaction.compactCalls.length).toBe(0);
    expect(phases(t.events).at(-1)).toBe('idle'); // belt-and-braces finally
    expect(t.deps.maxStepsReached.size).toBe(0);
  });

  it('rethrows context-length errors when no compaction service is wired', async () => {
    const t = mkDeps(); // no compactionService
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [{ throws: new Error('prompt is too long') }];
    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal }),
    ).rejects.toThrow('prompt is too long');
    expect(t.llm.calls.length).toBe(1);
  });

  it('[TPROV-AC-11] pruning that is enough keeps every message, the first one too, and is not reported as a failure', async () => {
    const reports: unknown[] = [];
    setCompactionTruncationReporter((notice) => {
      reports.push(notice);
    });
    const t = mkDeps();
    seedMany(t.store, 40);
    t.store.seedUserMessage('message_u99', 'continue');
    const pruned: MessageWithParts[][] = [];
    t.deps.compactionService = {
      checkNeedsCompaction: () => ({ shouldCompact: true, currentTokens: 9, threshold: 1, protectedTokens: 0 }),
      compact: async (messages: MessageWithParts[]) => {
        pruned.push(messages);
        return { success: true, messages, messagesCompacted: 0, tokensBefore: 9, tokensAfter: 1 };
      },
    } as unknown as CompactionService;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 1) }];

    try {
      await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    } finally {
      setCompactionTruncationReporter(null);
    }

    expect(pruned[0]!.length).toBeGreaterThan(30);
    expect(t.llm.calls[0]!.messages.length).toBeGreaterThanOrEqual(pruned[0]!.length);
    expect(reports).toEqual([]);
  });

  it('[TPROV-AC-10] CTX-020: compaction timeout in the normal path degrades to truncation instead of killing the turn and reports it', async () => {
    // 2026-09-30 M6 incident regression: a slow summarizer (thinking model on a
    // ~200K-token prompt) blew the 120s compaction timeout; the error propagated
    // and killed the turn, and every retry looped to death. The fix: the normal
    // path falls back to the same aggressive truncation the emergency path uses.
    const t = mkDeps();
    seedMany(t.store, 12);
    let compactAttempts = 0;
    const compaction = {
      checkNeedsCompaction: () => ({
        shouldCompact: true,
        currentTokens: 1500,
        threshold: 1000,
        protectedTokens: 0,
      }),
      // Never settles — simulates the hung >120s summarization call.
      compact: async () => {
        compactAttempts++;
        return new Promise(() => {}) as never;
      },
    } as unknown as CompactionService;
    t.deps.compactionService = compaction;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.deps.compactionTimeoutMs = 5; // ms — force the timeout deterministically
    t.llm.scripts = [
      { onText: ['recuperado'], response: r('end_turn', 10, 1) },
    ];

    const reports: Array<{ channelId: string; reason: string; messagesBefore: number; messagesAfter: number }> = [];
    setCompactionTruncationReporter((notice) => {
      reports.push(notice);
    });
    let result: Awaited<ReturnType<TurnDriver['runTurn']>>;
    try {
      result = await new TurnDriver(t.deps).runTurn(mkInput(), {
        signal: new AbortController().signal,
      });
    } finally {
      setCompactionTruncationReporter(null);
    }

    // The turn SURVIVED: compaction was attempted once, timed out, and the
    // turn continued with the truncated window instead of throwing.
    expect(compactAttempts).toBe(1);
    expect(result.parts.some((p) => p.type === 'text')).toBe(true);
    expect(result.parts.some((p) => p.type === 'text' && /truncat|timed out/i.test((p as { text?: string }).text ?? ''))).toBe(false);
    expect(reports).toEqual([
      expect.objectContaining({
        channelId: 'ch_1',
        reason: 'timeout',
        messagesAfter: 10,
      }),
    ]);
    expect(reports[0]!.messagesBefore).toBeGreaterThan(reports[0]!.messagesAfter);
    // No summary persisted on the truncation path.
    expect(t.store.compactionUpdates).toEqual([]);
    expect(t.deps.sessionSummaries.has(SESSION)).toBe(false);
  });

  it('CTX-020: non-timeout compaction errors still propagate (kill the turn)', async () => {
    const t = mkDeps();
    seedMany(t.store, 12);
    const compaction = {
      checkNeedsCompaction: () => ({
        shouldCompact: true,
        currentTokens: 1500,
        threshold: 1000,
        protectedTokens: 0,
      }),
      compact: async () => {
        throw new Error('summarizer exploded');
      },
    } as unknown as CompactionService;
    t.deps.compactionService = compaction;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.deps.compactionTimeoutMs = 5_000;

    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal }),
    ).rejects.toThrow('summarizer exploded');
  });

  it('CTX-020: emergency compaction timeout degrades to truncation (fallback no longer bypassed)', async () => {
    // The emergency path (prompt-too-long retry) had the same latent bug as the
    // normal path: a timeout throw bypassed its own aggressive-truncation
    // fallback, killing the turn. Regression: hung summarizer + context-length
    // error → the turn must still retry with the truncated window.
    const t = mkDeps();
    seedMany(t.store, 12);
    const compaction = {
      checkNeedsCompaction: () => ({
        shouldCompact: false,
        currentTokens: 0,
        threshold: 1000,
        protectedTokens: 0,
      }),
      compact: async () => {
        return new Promise(() => {}) as never; // never settles
      },
    } as unknown as CompactionService;
    t.deps.compactionService = compaction;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.deps.compactionTimeoutMs = 5;
    t.llm.scripts = [
      { throws: new Error('prompt is too long.') },
      { onText: ['recuperado'], response: r('end_turn', 10, 1) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // Turn survived: the timeout fell through to truncation and the retry ran.
    expect(t.llm.calls.length).toBe(2);
    // 12 messages → slice(-max(floor(12*0.3),10)) = last 10 → 2 fewer than the
    // original window (which also gained the in-flight assistant skeleton).
    expect(result.parts.some((p) => p.type === 'text')).toBe(true);
    expect(t.store.compactionUpdates).toEqual([]);
    expect(t.deps.sessionSummaries.has(SESSION)).toBe(false);
  });
});

describe('TurnDriver — INV-1 reconcile on load', () => {
  it('remediates an orphan tool_use via the REAL chain (detect → synthesize → reload)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.store.seedOrphanAssistant('message_orphan', 'call_orphan');
    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 1) }];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    // The orphan was remediated IN THE STORE before calling the LLM.
    const remediated = t.store.partByCallId('call_orphan')!;
    expect(remediated.state.status).toBe('error');
    expect((remediated.state as { error?: string }).error).toBe(
      'Tool execution did not complete (auto-recovered by INV-1 guard).',
    );
    expect((remediated as { meta?: { synthetic?: boolean } }).meta?.synthetic).toBe(true);
    // Load happened twice: initial + post-synthesis reload.
    expect(t.store.getMessagesCalls).toBe(2);
    // The LLM never saw a running orphan.
    const sentToolParts = t.llm.calls[0]!.messages
      .flatMap((m) => m.parts)
      .filter((p): p is ToolPart => p.type === 'tool');
    expect(sentToolParts.every((p) => p.state.status === 'error')).toBe(true);
  });
});

describe('TurnDriver — tool-arg eviction projection (TER-707 / CTX-016), I1', () => {
  it('I1-a: the LLM sees the elided value (key intact); callID/output survive; checkNeedsCompaction sees the SAME projection', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    const bigBody = 'w'.repeat(100_000);
    await seedCompletedTool(t.store, 'message_big', 'call_big', { path: '/f.ts', body: bigBody }, 'wrote 100000 bytes');

    let compactionSawMessages: MessageWithParts[] | undefined;
    t.deps.compactionService = {
      checkNeedsCompaction: (messages: MessageWithParts[]) => {
        compactionSawMessages = messages;
        return { shouldCompact: false, currentTokens: 0, threshold: 1000, protectedTokens: 0 };
      },
      compact: async () => ({ success: false, messagesCompacted: 0, tokensBefore: 0, tokensAfter: 0 }),
    } as unknown as CompactionService;
    t.deps.compactionConfig = COMPACTION_CONFIG;

    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 1) }];
    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const sentPart = t.llm.calls[0]!.messages
      .flatMap((m) => m.parts)
      .find((p): p is ToolPart => p.type === 'tool' && p.callID === 'call_big')!;
    const sentInput = (sentPart.state as { input: Record<string, unknown> }).input;
    // (i) key preserved intact, long value elided:
    expect(sentInput.path).toBe('/f.ts');
    expect(sentInput.body).not.toBe(bigBody);
    expect((sentInput.body as string).length).toBeLessThan(bigBody.length);
    // (ii) callID and output survive:
    expect(sentPart.callID).toBe('call_big');
    expect((sentPart.state as { output?: string }).output).toBe('wrote 100000 bytes');
    // (iii) checkNeedsCompaction already saw the PROJECTED window (elided, not raw):
    const compactionInput = compactionSawMessages!
      .flatMap((m) => m.parts)
      .find((p): p is ToolPart => p.type === 'tool' && p.callID === 'call_big')!
      .state as { input: Record<string, unknown> };
    expect(compactionInput.input.body).not.toBe(bigBody);
  });

  it('I1-b: the retry reload ALSO returns projected messages, not raw', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    const bigBody = 'w'.repeat(100_000);
    await seedCompletedTool(t.store, 'message_big', 'call_big', { path: '/f.ts', body: bigBody });

    const compaction = mkCompaction({
      success: true,
      summary: 'RESUMEN',
      messagesCompacted: 0,
      tokensBefore: 1000,
      tokensAfter: 100,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;
    t.llm.scripts = [
      { throws: new Error('prompt is too long.') },
      { onText: ['recuperado'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.llm.calls.length).toBe(2);
    const retryPart = t.llm.calls[1]!.messages
      .flatMap((m) => m.parts)
      .find((p): p is ToolPart => p.type === 'tool' && p.callID === 'call_big');
    expect(retryPart).toBeDefined();
    const retryInput = (retryPart!.state as { input: Record<string, unknown> }).input;
    expect(retryInput.body).not.toBe(bigBody);
  });

  it('I1-c: the retry reload ALSO remediates INV-1 — no non-terminal parts reach the LLM', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');

    const compaction = mkCompaction({
      success: true,
      summary: 'RESUMEN',
      messagesCompacted: 0,
      tokensBefore: 1000,
      tokensAfter: 100,
    });
    t.deps.compactionService = compaction.service;
    t.deps.compactionConfig = COMPACTION_CONFIG;

    const calls: StreamMessageOptions[] = [];
    let callCount = 0;
    t.deps.llmClient = {
      streamMessage: async (options: StreamMessageOptions) => {
        calls.push(options);
        callCount++;
        if (callCount === 1) {
          // Simulates a step that crashed AFTER its own load/projection ran but
          // BEFORE the LLM call returned: an orphan `running` tool part lands
          // in the store DURING this failing call, so step 0's own load never
          // saw it — only the retry's reload can catch it.
          t.store.seedOrphanAssistant('message_orphan', 'call_orphan');
          throw new Error('prompt is too long.');
        }
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 1 } };
      },
    } as unknown as ILLMClient;

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(calls.length).toBe(2);
    const retryToolParts = calls[1]!.messages
      .flatMap((m) => m.parts)
      .filter((p): p is ToolPart => p.type === 'tool');
    expect(retryToolParts.every((p) => p.state.status !== 'running')).toBe(true);
    const orphanPart = retryToolParts.find((p) => p.callID === 'call_orphan');
    expect(orphanPart).toBeDefined();
    expect(orphanPart!.state.status).toBe('error');
  });

  it('I1-d: kill-switch off — the LLM receives RAW args, unbounded', async () => {
    const t = mkDeps({ toolArgEviction: false });
    t.store.seedUserMessage('message_u01', 'hola');
    const bigBody = 'w'.repeat(100_000);
    await seedCompletedTool(t.store, 'message_big', 'call_big', { path: '/f.ts', body: bigBody });
    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 1) }];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const sentPart = t.llm.calls[0]!.messages
      .flatMap((m) => m.parts)
      .find((p): p is ToolPart => p.type === 'tool' && p.callID === 'call_big')!;
    const sentInput = (sentPart.state as { input: Record<string, unknown> }).input;
    expect(sentInput.body).toBe(bigBody);
  });
});

describe('TurnDriver — memory hooks (best-effort)', () => {
  it('beforeResponse runs only on step 0; afterResponse gets the exact turn summary', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_1', 'search', {})], response: r('tool_calls', 10, 1) },
      { onText: ['respuesta final'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.memoryCalls.before).toEqual(['hola']); // once, despite 2 steps
    expect(t.memoryCalls.after).toEqual([
      [
        'hola',
        'respuesta final',
        { sessionId: SESSION, context: 'channel-ch_1', toolsCalled: [] },
        // TER-650: memory hooks now receive an abort signal so a hung Qdrant
        // call can be cancelled by the turn's hook deadline.
        { signal: expect.any(AbortSignal) },
      ],
    ]);
  });

  it('a throwing beforeResponse does not break the turn', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.deps.memoryHooks = {
      beforeResponse: async () => {
        throw new Error('memory down');
      },
      afterResponse: async () => undefined,
    } as unknown as IMemoryHooks;
    t.llm.scripts = [{ onText: ['ok'], response: r('end_turn', 10, 1) }];
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    expect(result.info.id).toBe('message_turn_1');
  });
});

describe('TurnDriver — LLM stall timeout (TER-650)', () => {
  it('aborts a frozen stream as a timeout (network_error), not a user abort', async () => {
    // A stream that never emits a first token is a TTFT stall → bound by the
    // first-chunk window. Set it short so the test is fast.
    const t = mkDeps({ llmTtftTimeoutMs: 30 });
    t.store.seedUserMessage('message_u01', 'hola');
    // Stream that opens but never emits a token, never settles, and ignores the
    // abort signal — the exact phantom-session condition. Pre-TER-650 this hung
    // the turn until the reconciler closed it ~20 min later and billed it.
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = () =>
      new Promise(() => {});

    let caught: unknown;
    try {
      await new TurnDriver(t.deps).runTurn(mkInput(), {
        signal: new AbortController().signal,
      });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(OperationTimeoutError);
    // Classifies as network_error (a frozen socket), NOT aborted_by_user — so
    // the session ends `errored` with 0 tokens and the billing safety net drops
    // it. The name has no "abort"/"interrupt" substring the classifier keys on.
    expect((caught as { context?: { errorClass?: string } }).context?.errorClass).toBe(
      'connection',
    );
    expect((caught as Error).name).toBe('OperationTimeoutError');
    // The turn never reached tool dispatch.
    expect(t.executor.executions).toEqual([]);
  });

  it('does not trip a slow-but-streaming turn (tokens keep resetting the timer)', async () => {
    const t = mkDeps({ llmStallTimeoutMs: 40 });
    t.store.seedUserMessage('message_u01', 'hola');
    // Emit a chunk every 15ms for ~90ms (> the 40ms window) then finish. The
    // stall must never trip because each chunk kicks the timer.
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = async (
      opts: StreamMessageOptions,
    ) => {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 15));
        await opts.callbacks?.onText?.('x');
      }
      await opts.callbacks?.onTextEnd?.();
      return r('end_turn', 10, 1);
    };
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    expect(result.parts.some((p) => p.type === 'text')).toBe(true);
  });

  it('does not trip when only thinking deltas stream, then finishes (reasoning heartbeat, TER-650)', async () => {
    // The model emits ONLY thinking (no text/tool) for well past the inter-token
    // window, then answers. Pre-heartbeat (H2) this read as a frozen socket and
    // was killed as a timeout; now onThinking → onProgress keeps the guard alive.
    // TTFT 60ms covers the first delta (15ms); inter-token 30ms is shorter than
    // the total thinking span (90ms) — so without the heartbeat this WOULD trip.
    const t = mkDeps({ llmTtftTimeoutMs: 60, llmStallTimeoutMs: 30 });
    t.store.seedUserMessage('message_u01', 'hola');
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = async (
      opts: StreamMessageOptions,
    ) => {
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 15));
        await opts.callbacks?.onThinking?.('reasoning…');
      }
      await opts.callbacks?.onText?.('respuesta');
      await opts.callbacks?.onTextEnd?.();
      return r('end_turn', 10, 1);
    };
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    expect(result.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'respuesta')).toBe(true);
  });

  it('does not trip while a large tool call streams its input (tool-args heartbeat, TER-650)', async () => {
    // Adapters buffer tool input and only fire onToolCall at stream end, so a
    // model writing big tool arguments emits NO text/thinking for the whole
    // span. Pre-heartbeat this read as a frozen socket and killed a live stream
    // ("llm-stream timed out after 60000ms" in prod); now onToolInputDelta →
    // onProgress keeps the guard alive. The text chunk first switches the guard
    // to the short inter-token window (30ms), then the tool args span 90ms —
    // without the heartbeat this WOULD trip.
    const t = mkDeps({ llmTtftTimeoutMs: 60, llmStallTimeoutMs: 30 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok', isError: false }));
    let step = 0;
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = async (
      opts: StreamMessageOptions,
    ) => {
      if (step++ > 0) {
        await opts.callbacks?.onText?.('listo');
        await opts.callbacks?.onTextEnd?.();
        return r('end_turn', 10, 1);
      }
      await opts.callbacks?.onText?.('déjame buscar');
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 15));
        await opts.callbacks?.onToolInputDelta?.('{"query":"…"');
      }
      await opts.callbacks?.onTextEnd?.();
      await opts.callbacks?.onToolCall?.(tc('call_1', 'search', { query: '…' }));
      return r('tool_calls', 10, 1);
    };
    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });
    // The stall guard never tripped: the tool executed and the turn completed.
    expect(t.executor.executions.map((e) => e.name)).toContain('search');
    expect(result.info.id).toBeDefined();
  });

  it('aborts a turn that outruns the absolute deadline as a timeout, not a user abort (TER-650)', async () => {
    // A stream that keeps emitting tokens (so the per-stream stall guard never
    // fires) but never finishes — only the absolute turn deadline can cut it.
    // Must reject with OperationTimeoutError (→ network_error), never
    // aborted_by_user. Emits every 10ms via an interval and unwinds on the
    // deadline-derived abort so no timer leaks past the test.
    const t = mkDeps({ turnDeadlineMs: 40 });
    t.store.seedUserMessage('message_u01', 'hola');
    (t.deps.llmClient as { streamMessage: unknown }).streamMessage = (
      opts: StreamMessageOptions,
    ) =>
      new Promise((_resolve, reject) => {
        const iv = setInterval(() => {
          void opts.callbacks?.onText?.('x');
        }, 10);
        opts.signal?.addEventListener(
          'abort',
          () => {
            clearInterval(iv);
            reject(opts.signal?.reason ?? new Error('aborted'));
          },
          { once: true },
        );
      });

    let caught: unknown;
    try {
      await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });
    } catch (e) {
      caught = e;
    }
    // The deadline (40ms) fires long before any natural end. withOperationTimeout
    // force-rejects with the timeout regardless of when the stream unwinds.
    expect(caught).toBeInstanceOf(OperationTimeoutError);
    expect((caught as { context?: { errorClass?: string } }).context?.errorClass).toBe('connection');
    expect((caught as Error).name).toBe('OperationTimeoutError');
    expect((caught as { operation?: string }).operation).toBe('turn-deadline');
  });
});

describe('TurnAccumulator', () => {
  it('recordUsage accumulates across steps (missing fields count as 0)', () => {
    const acc = new TurnAccumulator();
    acc.recordUsage({ inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 5 });
    acc.recordUsage({ inputTokens: 50, cacheCreationInputTokens: 7 });
    acc.recordUsage(undefined);
    expect(acc.getUsage()).toEqual({
      inputTokens: 150,
      outputTokens: 10,
      cacheReadTokens: 5,
      cacheWriteTokens: 7,
      reasoningTokens: 0, // TER-615: new accumulator field, 0 when no provider reports it
      usageEstimated: false, // false when no step reported estimated usage
    });
  });

  it('setBreakdownIfFirst scales by realInput/estimated and is idempotent', () => {
    const acc = new TurnAccumulator();
    const base = {
      system: 100,
      tools: 0,
      examples: 0,
      summary: 0,
      memory: 0,
      latest: 100,
      conversation: 50, // NOT part of totalFromBreakdown — scaled anyway
    };
    // estimated total = 200 (system+latest); real = 400 → factor 2.
    const scaled = acc.setBreakdownIfFirst(base, 400, 33);
    expect(scaled).toEqual({
      system: 200,
      tools: 0,
      examples: 0,
      summary: 0,
      previous: 0,
      memory: 0,
      context: 0,
      latest: 200,
      conversation: 100,
      toolCalls: 0,
      toolResults: 0,
      output: 33,
    });
    expect(acc.getBreakdown()).toEqual(scaled);
    // Second call is a no-op.
    expect(acc.setBreakdownIfFirst(base, 800, 99)).toBeUndefined();
    expect(acc.getBreakdown()).toEqual(scaled);
  });

  it('setBreakdownIfFirst with realInputTokens<=0 records nothing', () => {
    const acc = new TurnAccumulator();
    expect(
      acc.setBreakdownIfFirst(
        { system: 1, tools: 0, examples: 0, summary: 0, memory: 0, conversation: 0 },
        0,
        5,
      ),
    ).toBeUndefined();
    expect(acc.getBreakdown()).toBeUndefined();
  });

  it('getToolCalls returns undefined when empty (not [])', () => {
    const acc = new TurnAccumulator();
    expect(acc.getToolCalls()).toBeUndefined();
    acc.recordToolCalls([
      { toolCallId: 'c1', toolName: 't', status: 'completed' },
    ]);
    expect(acc.getToolCalls()).toEqual([
      { toolCallId: 'c1', toolName: 't', status: 'completed' },
    ]);
  });
});

describe('TurnDriver.runTurn — wrapper telemetry fallback (TER-615 follow-up)', () => {
  it('measures ttft/latency in the wrapper when the adapter emits no onFinish', async () => {
    // BYOK adapters (anthropic / openai / gemini / …) never call onFinish, so
    // before this fix latencyMs/ttftMs stayed undefined → Model Health blank.
    // The wrapper now measures wall-clock around the call. Drive the injected
    // clock from inside streamMessage to assert exact figures.
    let fakeNow = 5_000_000;
    const t = mkDeps({ clock: { now: () => fakeNow } });
    t.store.seedUserMessage('message_u01', 'hola');
    const byokClient = {
      getProviderInfo: () => ({
        name: 'anthropic',
        model: 'claude',
        capabilities: { streaming: true, tools: false, thinking: false, vision: false },
      }),
      async streamMessage(opts: StreamMessageOptions): Promise<LLMResponse> {
        fakeNow += 40; // 40 ms to the first streamed chunk → TTFT
        await opts.callbacks?.onText?.('hola!');
        await opts.callbacks?.onTextEnd?.();
        fakeNow += 60; // 60 ms more before returning → 100 ms total latency
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } };
      },
    };
    (t.deps as { llmClient: ILLMClient }).llmClient = byokClient as unknown as ILLMClient;

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const meta = (t.completions[0] as Record<string, unknown>)
      .responseMetadata as Record<string, unknown>;
    expect(meta.ttftMs).toBe(40);
    expect(meta.latencyMs).toBe(100);
    expect(meta.finishReason).toBe('end_turn');
  });

  it('lets the adapter-reported onFinish latency win over the wrapper measurement', async () => {
    // When the adapter DOES emit onFinish (OpenAI-compatible), its figures are
    // canonical — the wrapper must not override or double-count them.
    let fakeNow = 9_000_000;
    const t = mkDeps({ clock: { now: () => fakeNow } });
    t.store.seedUserMessage('message_u01', 'hola');
    const emittingClient = {
      getProviderInfo: () => ({
        name: 'teros',
        model: 'kimi',
        capabilities: { streaming: true, tools: false, thinking: false, vision: false },
      }),
      async streamMessage(opts: StreamMessageOptions): Promise<LLMResponse> {
        fakeNow += 40; // the wrapper would measure 40 ttft / 100 latency…
        await opts.callbacks?.onText?.('hola!');
        await opts.callbacks?.onTextEnd?.();
        fakeNow += 60;
        // …but the adapter reports its own, more precise figures.
        await opts.callbacks?.onFinish?.({
          ttftMs: 7,
          latencyMs: 123,
          actualProvider: 'fireworks',
        });
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } };
      },
    };
    (t.deps as { llmClient: ILLMClient }).llmClient = emittingClient as unknown as ILLMClient;

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    const meta = (t.completions[0] as Record<string, unknown>)
      .responseMetadata as Record<string, unknown>;
    expect(meta.ttftMs).toBe(7); // adapter, not the wrapper's 40
    expect(meta.latencyMs).toBe(123); // adapter, not the wrapper's 100
    expect(meta.actualProvider).toBe('fireworks');
  });
});

// ---------------------------------------------------------------------------
// Fakes — faithful to the real boundaries.
// ---------------------------------------------------------------------------

/**
 * Live in-memory SessionStore: upsert-by-id with snapshots at write time, so
 * reloads (INV-1, post-compaction) observe exactly what was persisted.
 * updateCompactionSummary drops compacted messages — replicating the
 * compaction-boundary behavior of MongoSessionStore.
 */
class FakeSessionStore {
  private messages = new Map<string, Record<string, unknown>>();
  private parts = new Map<string, Part>();
  summaryToReturn?: string;
  getMessagesCalls = 0;
  compactionUpdates: Array<[string, string, string[]]> = [];

  seedUserMessage(id: string, text: string): void {
    this.messages.set(id, {
      id,
      sessionID: SESSION,
      role: 'user',
      time: { created: Date.now() },
    });
    this.parts.set(`part_${id}`, {
      id: `part_${id}`,
      sessionID: SESSION,
      messageID: id,
      type: 'text',
      text,
      time: { start: Date.now(), end: Date.now() },
    } as Part);
  }

  seedOrphanAssistant(id: string, callID: string): void {
    this.messages.set(id, {
      id,
      sessionID: SESSION,
      role: 'assistant',
      time: { created: Date.now() },
      system: [],
      modelID: '',
      providerID: '',
      mode: 'build',
      path: { cwd: '/', root: '/' },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
    this.parts.set(`part_${callID}`, {
      id: `part_${callID}`,
      sessionID: SESSION,
      messageID: id,
      type: 'tool',
      tool: 'search',
      callID,
      state: { status: 'running', input: {}, time: { start: Date.now() } },
    } as ToolPart);
  }

  async getMessagesForLLM(_sessionId: string): Promise<{
    summary?: string;
    messages: MessageWithParts[];
  }> {
    this.getMessagesCalls += 1;
    return { summary: this.summaryToReturn, messages: this.snapshot() };
  }

  private snapshot(): MessageWithParts[] {
    return [...this.messages.values()].map((info) => ({
      info: structuredClone(info),
      parts: [...this.parts.values()]
        .filter((p) => p.messageID === (info as { id: string }).id)
        .map((p) => structuredClone(p)),
    })) as unknown as MessageWithParts[];
  }

  async writeMessage(m: { id: string }): Promise<void> {
    this.messages.set(m.id, structuredClone(m) as Record<string, unknown>);
  }

  async writePart(p: Part): Promise<void> {
    this.parts.set(p.id, structuredClone(p));
  }

  async listParts(messageId: string): Promise<Part[]> {
    return [...this.parts.values()]
      .filter((p) => p.messageID === messageId)
      .map((p) => structuredClone(p));
  }

  async updateCompactionSummary(
    sessionId: string,
    summary: string,
    compactedIds: string[],
  ): Promise<void> {
    this.compactionUpdates.push([sessionId, summary, compactedIds]);
    for (const id of compactedIds) this.messages.delete(id);
    this.summaryToReturn = summary;
  }

  async touchSession(): Promise<void> {}

  partByCallId(callID: string): ToolPart | undefined {
    return [...this.parts.values()].find(
      (p): p is ToolPart => p.type === 'tool' && p.callID === callID,
    );
  }
}

type TurnScript =
  | { onText?: string[]; toolCalls?: ToolCall[]; response: LLMResponse }
  | { throws: Error };

/** Scripted LLM: drives the real streaming callbacks, then returns the response. */
class ScriptedLLMClient {
  scripts: TurnScript[] = [];
  calls: StreamMessageOptions[] = [];
  /** Fires right after a scripted call returns — lets tests hit the stream→dispatch window. */
  afterCall?: () => void;

  async streamMessage(options: StreamMessageOptions): Promise<LLMResponse> {
    this.calls.push(options);
    const script = this.scripts.shift();
    if (!script) throw new Error(`ScriptedLLMClient: no script for call #${this.calls.length}`);
    if ('throws' in script) throw script.throws;
    for (const chunk of script.onText ?? []) await options.callbacks?.onText?.(chunk);
    if (script.onText?.length) await options.callbacks?.onTextEnd?.();
    for (const toolCall of script.toolCalls ?? []) {
      await options.callbacks?.onToolCall?.(toolCall);
    }
    this.afterCall?.();
    return script.response;
  }
}

type ToolBehavior = (
  input: Record<string, unknown>,
  options: ToolExecutionOptions,
) => Promise<ToolExecutionResult>;

class FakeToolExecutor {
  tools = [mkTool('search'), mkTool('alpha'), mkTool('beta'), mkTool('hang'), mkTool('never')];
  executions: Array<{
    name: string;
    input: Record<string, unknown>;
    options: ToolExecutionOptions;
  }> = [];
  private behaviors = new Map<string, ToolBehavior>();
  /** Tools the manifest marks concurrency-safe. Everything else is serial. */
  concurrent = new Set<string>();

  behave(name: string, behavior: ToolBehavior): void {
    this.behaviors.set(name, behavior);
  }

  async classifyDispatch(name: string): Promise<'concurrent' | 'serial'> {
    return this.concurrent.has(name) ? 'concurrent' : 'serial';
  }

  getTools() {
    return this.tools;
  }

  /** Mirrors McaToolExecutor.getAllToolNames(): the FULL inventory including
   * tools hidden from getTools() in proxy mode. Empty by default so existing
   * tests (no proxy) see the union = getTools() names only. */
  allToolNames: string[] = [];

  getAllToolNames(): string[] {
    return this.allToolNames;
  }

  async executeTool(
    name: string,
    input: Record<string, unknown>,
    options: ToolExecutionOptions = {},
  ): Promise<ToolExecutionResult> {
    this.executions.push({ name, input, options });
    const behavior = this.behaviors.get(name);
    if (!behavior) return { output: `ok:${name}`, isError: false };
    return behavior(input, options);
  }
}

const COMPACTION_CONFIG = {
  triggerAt: 1000,
  targetSize: 600,
  protectRecent: 100,
  contextSize: 2000,
};

function mkCompaction(result: {
  success: boolean;
  summary?: string;
  error?: string;
  messagesCompacted: number;
  tokensBefore: number;
  tokensAfter: number;
}) {
  const compactCalls: MessageWithParts[][] = [];
  const compactOpts: Array<{ signal?: AbortSignal; lane?: string } | undefined> = [];
  const service = {
    checkNeedsCompaction: () => ({
      shouldCompact: false,
      currentTokens: 0,
      threshold: 1000,
      protectedTokens: 0,
    }),
    compact: async (messages: MessageWithParts[], opts?: { signal?: AbortSignal; lane?: string }) => {
      compactCalls.push(messages);
      compactOpts.push(opts);
      return result;
    },
  } as unknown as CompactionService;
  return { service, compactCalls, compactOpts };
}

function mkDeps(overrides: Partial<TurnDriverDeps> = {}) {
  const store = new FakeSessionStore();
  const llm = new ScriptedLLMClient();
  const executor = new FakeToolExecutor();
  const events: StreamEvent[] = [];
  const completions: unknown[] = [];
  const memoryCalls = { before: [] as string[], after: [] as unknown[] };

  const publisher = new StreamPublisher('agent_test', {
    enabled: true,
    throttleMs: 0,
    maxChunkSize: 1,
  });
  publisher.onStream((ev) => {
    events.push(structuredClone(ev) as StreamEvent);
  });
  publisher.onMessageComplete((data) => {
    completions.push(structuredClone(data));
  });

  const deps: TurnDriverDeps = {
    sessionStore: store as unknown as SessionStore,
    llmClient: llm as unknown as ILLMClient,
    toolExecutor: executor,
    memoryHooks: {
      beforeResponse: async (userText: string) => {
        memoryCalls.before.push(userText);
        return '';
      },
      afterResponse: async (...args: unknown[]) => {
        memoryCalls.after.push(args);
      },
    } as unknown as IMemoryHooks,
    streamPublisher: publisher,
    agentId: 'agent_test',
    cacheBlockSize: 0,
    maxSteps: 5,
    interruptStrategy: boundaryAware,
    maxStepsReached: new Map(),
    // An ordinary conversation by default; the task-run cases override it.
    taskOf: async () => null,
    stepResetRequested: new Map(),
    turnEndRequested: new Map(),
    sessionSummaries: new Map(),
    lastCompactionAt: new Map(),
    toolExecutionMode: 'sequential',
    // Deterministic clock so the wrapper-measured latency/ttft (TER-615
    // follow-up) is 0 by default → the timing fallback stays silent and these
    // tests keep asserting only the adapter/metadata telemetry. Override per
    // test to drive real wrapper timing.
    clock: { now: () => FIXED_NOW },
    ...overrides,
  };
  return { deps, store, llm, executor, publisher, events, completions, memoryCalls };
}

function mkInput(overrides: Partial<PromptInput> = {}): PromptInput {
  return {
    sessionID: SESSION,
    userId: 'user_1',
    channelId: 'ch_1',
    parts: [{ type: 'text', text: 'hola' }],
    assistantTurnId: 'message_turn_1',
    systemPrompt: 'eres un agente de test',
    sessionUsageId: 'usage_1',
    ...overrides,
  };
}

function mkTool(name: string) {
  return {
    name,
    description: 'test tool',
    input_schema: { type: 'object' as const, properties: {} },
  };
}

function tc(id: string, name: string, input: Record<string, unknown>): ToolCall {
  return { id, name, input: input as Record<string, any> };
}

function r(
  stopReason: LLMResponse['stopReason'],
  inputTokens: number,
  outputTokens: number,
): LLMResponse {
  return { stopReason, usage: { inputTokens, outputTokens } };
}

function seedMany(store: FakeSessionStore, n: number): void {
  for (let i = 1; i <= n; i++) {
    store.seedUserMessage(`message_u${String(i).padStart(2, '0')}`, `mensaje ${i}`);
  }
}

/** Seeds a COMPLETED assistant tool-call (TER-707/CTX-016 fixtures). */
async function seedCompletedTool(
  store: FakeSessionStore,
  messageId: string,
  callID: string,
  input: unknown,
  output = 'ok',
): Promise<void> {
  await store.writeMessage({
    id: messageId,
    sessionID: SESSION,
    role: 'assistant',
    time: { created: Date.now() },
    system: [],
    modelID: '',
    providerID: '',
    mode: 'build',
    path: { cwd: '/', root: '/' },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  await store.writePart({
    id: `part_${callID}`,
    sessionID: SESSION,
    messageID: messageId,
    type: 'tool',
    tool: 'filesystem_write',
    callID,
    state: {
      status: 'completed',
      input,
      output,
      title: 't',
      metadata: {},
      time: { start: 0, end: 1 },
    },
  } as ToolPart);
}

function phases(events: StreamEvent[]): string[] {
  return events
    .filter((e) => e.message.type === 'agent_phase')
    .map((e) => (e.message as { phase: string }).phase);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function until(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('until(): condition not met in time');
    await sleep(5);
  }
}

describe('TurnDriver — mid-turn billing cut (FASE 0.5)', () => {
  it('blocks the next LLM call when billingGate throws, without finishing the turn', async () => {
    let billingCalls = 0;
    let lastUserId = '';
    const billingGate = async (userId: string) => {
      billingCalls++;
      lastUserId = userId;
      throw new Error('HOURS_EXHAUSTED');
    };
    const t = mkDeps({ billingGate });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      // step 0: tool_calls → would continue to step 1 (gate NOT called at step 0)
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      // step 1: must NEVER run — the mid-turn gate cuts before this LLM call
      { onText: ['fin'], response: r('end_turn', 50, 5) },
    ];

    const driver = new TurnDriver(t.deps);
    await expect(
      driver.runTurn(mkInput(), { signal: new AbortController().signal }),
    ).rejects.toThrow('HOURS_EXHAUSTED');

    // Only the first LLM call ran; the continuation was blocked mid-turn.
    expect(t.llm.calls.length).toBe(1);
    // Gate checked exactly once, at the start of step 1 (step > 0), with the turn's userId.
    expect(billingCalls).toBe(1);
    expect(lastUserId).toBe('user_1');
  });

  it('does not gate step 0 and lets the turn finish when billingGate passes', async () => {
    let billingCalls = 0;
    const billingGate = async () => {
      billingCalls++;
    };
    const t = mkDeps({ billingGate });
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      { onText: ['fin'], response: r('end_turn', 50, 5) },
    ];

    const driver = new TurnDriver(t.deps);
    await driver.runTurn(mkInput(), { signal: new AbortController().signal });

    // Both LLM calls ran; gate checked once (only at step 1, never at step 0).
    expect(t.llm.calls.length).toBe(2);
    expect(billingCalls).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Silent-turn regression (2026-09-24): max_tokens + 0 content + 0 tool calls.
//
// Real repro (glm-5p3 via fireworks): the model spent the whole output budget
// on reasoning (finish_reason=length, contentChars=0). The turn then "completed"
// with an EMPTY assistant message - no channel text_chunk ever fired, so no
// channel message was created, no error thrown, nothing persisted the user
// could see. Every new user message repeated the identical cycle: the channel
// appeared dead. Contract after the fix: a turn NEVER ends silently - it either
// produces content/tool calls (retry with a larger budget) or leaves a visible
// error part in the channel.
// ---------------------------------------------------------------------------

describe('TurnDriver - silent turn on max_tokens with zero content', () => {
  // The glm-5p3 repro shape: budget exhausted in reasoning, no content chunks,
  // no tool calls. usage.outputTokens is the wall the model actually hit.
  const emptyMaxTokens = (): LLMResponse => ({
    stopReason: 'max_tokens',
    usage: { inputTokens: 800, outputTokens: 1682, reasoningTokens: 940 },
  });

  // Pre-fix repro (kept as documentation): an empty max_tokens response used to
  // end the turn with ZERO parts, zero channel events and zero errors - silent
  // death. That exact test now fails against the fix BY DESIGN (the guard
  // retries, consuming a second script), so it lives on as this edge case:
  // the same silent shape but with NO usage figures (degraded provider path)
  // must still retry, using the 8192 floor budget.
  it('the retry budget never exceeds the model output limit', async () => {
    const t = mkDeps({ maxOutputTokens: 32768 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      { response: { stopReason: 'max_tokens', usage: { inputTokens: 800, outputTokens: 32768 } } },
      { onText: ['recuperado'], response: r('end_turn', 10, 5) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.llm.calls.length).toBe(2);
    expect(t.llm.calls[1]!.maxTokens).toBe(32768);
  });

  it('a model limit above the scaled budget leaves the budget as it was', async () => {
    const t = mkDeps({ maxOutputTokens: 32768 });
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      { response: { stopReason: 'max_tokens', usage: { inputTokens: 800, outputTokens: 1000 } } },
      { onText: ['recuperado'], response: r('end_turn', 10, 5) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.llm.calls[1]!.maxTokens).toBe(8192);
  });

  it('empty max_tokens with NO usage - retry fires with the 8192 floor budget', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      // Silent shape, no usage at all (some degraded Together/Fireworks paths).
      { response: { stopReason: 'max_tokens' } },
      { onText:['recuperado'], response: r('end_turn', 10, 5) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    expect(t.llm.calls.length).toBe(2);
    // No outputTokens to scale -> the floor kicks in.
    expect(t.llm.calls[1]!.maxTokens).toBe(8192);
    expect(
      result.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'recuperado'),
    ).toBe(true);
  });

  it('(a) max_tokens + empty - retry with larger budget - content OK, no duplicate turn header', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      { response: emptyMaxTokens() }, // attempt 1: silent shape
      { onText: ['respuesta recuperada'], response: r('end_turn', 800, 50) }, // retry: OK
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // Retry happened exactly once, with a larger explicit maxTokens.
    expect(t.llm.calls.length).toBe(2);
    expect(t.llm.calls[1]!.maxTokens).toBeGreaterThan(0);
    // 1682 output tokens hit the wall - retry budget scales the real wall x4.
    expect(t.llm.calls[1]!.maxTokens).toBeGreaterThanOrEqual(1682 * 4);
    // The turn now ends with visible content.
    expect(
      result.parts.some(
        (p) => p.type === 'text' && (p as { text: string }).text === 'respuesta recuperada',
      ),
    ).toBe(true);
    expect(result.info.error).toBeUndefined();
    // text_chunk events fired - the backend would create the channel message.
    const textChunks = t.events.filter(
      (ev) => (ev.message as { type?: string }).type === 'text_chunk',
    );
    expect(textChunks.length).toBeGreaterThan(0);
    // No error part leaked into the store from the failed first attempt.
    expect(result.parts.every((p) => p.type !== 'tool')).toBe(true);
  });

  it('(b) max_tokens + empty - retry ALSO empty - typed MessageOutputLengthError thrown, never silence', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [
      { response: emptyMaxTokens() }, // attempt 1: silent shape
      { response: emptyMaxTokens() }, // retry: still silent shape
    ];

    // Fix B (2026-09-30): the error is now a TYPED throw (MessageOutputLengthError,
    // an AgentError) so the backend renders the standard error card with a working
    // Retry button — not a plain assistant text bubble masquerading as a reply.
    await expect(
      new TurnDriver(t.deps).runTurn(mkInput(), {
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      name: 'MessageOutputLengthError',
      type: 'llm',
      userMessage: expect.stringContaining('max_tokens'),
    });

    expect(t.llm.calls.length).toBe(2); // exactly one retry, no loop
    // No error text masquerading as an assistant reply — nothing persisted.
    const textChunks = t.events.filter(
      (ev) => (ev.message as { type?: string }).type === 'text_chunk',
    );
    expect(textChunks.length).toBe(0);
  });

  it('(b2) user abort mid-reasoning - no budget retry, no error text, turn ends silently for the user', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    // The 2026-09-30 incident shape: adapter promotes an aborted stream to
    // max_tokens (legacy behavior — the adapter is since fixed too, but the
    // TurnDriver must defend on its own). The signal is already aborted when
    // the response lands.
    const aborted = new AbortController();
    aborted.abort();
    t.llm.scripts = [
      { response: emptyMaxTokens() }, // silent shape + aborted signal
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: aborted.signal,
    });

    // No retry fired, no error surfaced — the user asked to stop.
    expect(t.llm.calls.length).toBe(1);
    const textChunks = t.events.filter(
      (ev) => (ev.message as { type?: string }).type === 'text_chunk',
    );
    expect(textChunks.length).toBe(0);
    expect(result.parts.filter((p) => p.type === 'text')).toHaveLength(0);
    expect(result.info.error).toBeUndefined();
  });

  it('(c) normal end_turn response - behavior unchanged (no retry, single call)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.llm.scripts = [{ onText: ['hola!'], response: r('end_turn', 10, 2) }];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    expect(t.llm.calls.length).toBe(1);
    expect(t.llm.calls[0]!.maxTokens).toBeUndefined(); // no explicit budget injection
    expect(
      result.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'hola!'),
    ).toBe(true);
    expect(result.info.error).toBeUndefined();
  });

  it('(d) tool_calls response - behavior unchanged (no retry, tools dispatch normally)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({ output: 'ok:search', isError: false }));
    t.llm.scripts = [
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      { onText: ['fin'], response: r('end_turn', 150, 5) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // Two calls, but BOTH are the normal tool loop - no budget retry involved
    // (the first call had tool calls, so the silent-turn path never triggers).
    expect(t.llm.calls.length).toBe(2);
    expect(t.llm.calls[1]!.maxTokens).toBeUndefined();
    expect(t.executor.executions.length).toBe(1);
    expect(
      result.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'fin'),
    ).toBe(true);
    expect(result.info.error).toBeUndefined();
  });

  it('max_tokens WITH partial content - no retry (content exists, turn is not silent)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    // Truncated mid-answer: stopReason max_tokens but content was produced -
    // the user sees a (cut) reply. Retrying here would duplicate the partial
    // answer, so the fix must NOT trigger.
    t.llm.scripts = [
      { onText: ['respuesta parcia'], response: r('max_tokens', 100, 2000) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    expect(t.llm.calls.length).toBe(1);
    expect(
      result.parts.some(
        (p) => p.type === 'text' && (p as { text: string }).text === 'respuesta parcia',
      ),
    ).toBe(true);
    expect(result.info.error).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Deterministic turn end on endsTurn (2026-10-25, Pablo decision — task
// task_5a96f0ee5c7fede9). A tool result with endsTurn: true (the
// permission_requested / form_displayed markers) must end the turn IN THE
// SYSTEM — no second LLM call hoping the model obeys the textual
// instruction. Reuses the existing step_end 'break' path (TER-445 queue
// interrupt): remaining tools of the step are synthesized (INV-1 intact).
// ---------------------------------------------------------------------------
describe('TurnDriver — deterministic turn end on endsTurn', () => {
  it('a tool result with endsTurn: true ends the turn with NO second LLM call', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('search', async () => ({
      output: JSON.stringify({ status: 'permission_requested', instruction: 'end your turn' }),
      isError: false,
      endsTurn: true,
    }));
    // Script 2 exists to prove it is NEVER consumed — the turn must die at the
    // step_end after the tool, not continue the loop.
    t.llm.scripts = [
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      { onText: ['no debe correr'], response: r('end_turn', 150, 5) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // Exactly ONE LLM call — the marker cut the turn deterministically.
    expect(t.llm.calls.length).toBe(1);
    // The tool ran and its marker result was persisted (completed, isError false).
    const part = t.store.partByCallId('call_a')!;
    expect(part.state.status).toBe('completed');
    expect((part.state as { output?: string }).output).toContain('permission_requested');
    // The turn resolves with the step's assistant message (queue-interrupt
    // path contract): callers expect a MessageWithParts, not undefined.
    expect(result.info.id).toBe('message_turn_1');
    // Usage was published — the consumed LLM call is not silently lost.
    expect(t.completions.length).toBe(1);
    // Cleanup ran on this exit path.
    expect(phases(t.events).at(-1)).toBe('idle');
  });

  it('[PERMB-AC-1] a form marker (form_displayed) still synthesizes the rest of the step as Skipped (INV-1 intact)', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('alpha', async () => ({
      output: 'marker',
      isError: false,
      endsTurn: true,
      awaiting: 'form' as const,
    }));
    t.executor.behave('beta', async () => ({ output: 'ok:beta', isError: false }));
    t.executor.behave('hang', async () => ({ output: 'ok:hang', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [
          tc('call_a', 'alpha', {}),
          tc('call_b', 'beta', {}),
          tc('call_c', 'hang', {}),
        ],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['no debe correr'], response: r('end_turn', 10, 1) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // Only the first tool reached the executor — 2 and 3 never executed.
    expect(t.executor.executions.map((e) => e.name)).toEqual(['alpha']);
    // INV-1: every tool_use has its tool_result — 3 tool parts, all settled.
    const partA = t.store.partByCallId('call_a')!;
    const partB = t.store.partByCallId('call_b')!;
    const partC = t.store.partByCallId('call_c')!;
    expect(partA.state.status).toBe('completed'); // real marker result
    expect((partA.state as { output?: string }).output).toBe('marker');
    // Synthesized as skipped — NOT executed, NOT error.
    expect(partB.state.status).toBe('completed');
    expect((partB.state as { output?: string }).output).toContain('Skipped');
    expect(partC.state.status).toBe('completed');
    expect((partC.state as { output?: string }).output).toContain('Skipped');
    // The turn died at the step_end — one LLM call total.
    expect(t.llm.calls.length).toBe(1);
    expect(result.info.id).toBe('message_turn_1');
  });

  it('a kind-less endsTurn (backward compatible) behaves as the form case: the rest is Skipped', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    t.executor.behave('alpha', async () => ({ output: 'marker', isError: false, endsTurn: true }));
    t.executor.behave('beta', async () => ({ output: 'ok:beta', isError: false }));
    t.llm.scripts = [
      {
        toolCalls: [tc('call_a', 'alpha', {}), tc('call_b', 'beta', {})],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['no debe correr'], response: r('end_turn', 10, 1) },
    ];

    await new TurnDriver(t.deps).runTurn(mkInput(), { signal: new AbortController().signal });

    expect(t.executor.executions.map((e) => e.name)).toEqual(['alpha']);
    expect((t.store.partByCallId('call_b')!.state as { output?: string }).output).toContain('Skipped');
    expect(t.llm.calls.length).toBe(1);
  });

  it('[PERMB-AC-1] permission markers do not skip the step: A(ask) B(allow) C(ask) all dispatch, one LLM call', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    const marker = (tool: string) =>
      JSON.stringify({ status: 'permission_requested', tool, instruction: 'end your turn' });
    t.executor.behave('alpha', async () => ({
      output: marker('alpha'),
      isError: false,
      endsTurn: true,
      awaiting: 'permission' as const,
    }));
    t.executor.behave('beta', async () => ({ output: 'ok:beta', isError: false }));
    t.executor.behave('gamma', async () => ({
      output: marker('gamma'),
      isError: false,
      endsTurn: true,
      awaiting: 'permission' as const,
    }));
    t.llm.scripts = [
      {
        toolCalls: [
          tc('call_a', 'alpha', {}),
          tc('call_b', 'beta', {}),
          tc('call_c', 'gamma', {}),
        ],
        response: r('tool_calls', 10, 1),
      },
      { onText: ['no debe correr'], response: r('end_turn', 10, 1) },
    ];

    const result = await new TurnDriver(t.deps).runTurn(mkInput(), {
      signal: new AbortController().signal,
    });

    // All three reached the executor, in array order, one at a time.
    expect(t.executor.executions.map((e) => e.name)).toEqual(['alpha', 'beta', 'gamma']);
    const partA = t.store.partByCallId('call_a')!;
    const partB = t.store.partByCallId('call_b')!;
    const partC = t.store.partByCallId('call_c')!;
    expect(partA.state.status).toBe('completed');
    expect((partA.state as { output?: string }).output).toBe(marker('alpha'));
    expect(partB.state.status).toBe('completed');
    expect((partB.state as { output?: string }).output).toBe('ok:beta');
    expect(partC.state.status).toBe('completed');
    expect((partC.state as { output?: string }).output).toBe(marker('gamma'));
    for (const p of [partA, partB, partC]) {
      expect((p.state as { output?: string }).output ?? '').not.toContain('Skipped');
    }
    // The turn still ends deterministically at the step end.
    expect(t.llm.calls.length).toBe(1);
    expect(result.info.id).toBe('message_turn_1');
  });

  it('the flag is NOT inherited by the next turn on the same session', async () => {
    const t = mkDeps();
    t.store.seedUserMessage('message_u01', 'hola');
    let callCount = 0;
    t.executor.behave('search', async () => {
      callCount++;
      return callCount === 1
        ? { output: 'marker', isError: false, endsTurn: true }
        : { output: 'ok:search', isError: false };
    });
    t.llm.scripts = [
      // Turn 1: tool with endsTurn → turn dies.
      { toolCalls: [tc('call_a', 'search', { q: 'x' })], response: r('tool_calls', 100, 10) },
      // Turn 2 (next user message): normal tool → text. Two calls.
      { toolCalls: [tc('call_b', 'search', { q: 'y' })], response: r('tool_calls', 100, 10) },
      { onText: ['fin'], response: r('end_turn', 150, 5) },
    ];

    const driver = new TurnDriver(t.deps);
    await driver.runTurn(mkInput(), { signal: new AbortController().signal });
    expect(t.llm.calls.length).toBe(1);

    // Second turn on the SAME session (same deps maps): must run to completion
    // with the normal tool loop — the endsTurn flag was cleaned in the finally.
    const result2 = await driver.runTurn(
      mkInput({ assistantTurnId: 'message_turn_2' }),
      { signal: new AbortController().signal },
    );
    expect(t.llm.calls.length).toBe(3); // 1 (turn 1) + 2 (turn 2 tool + text)
    expect(
      result2.parts.some((p) => p.type === 'text' && (p as { text: string }).text === 'fin'),
    ).toBe(true);
    // The second turn's tool executed normally — no synthesized skip.
    const partB = t.store.partByCallId('call_b')!;
    expect(partB.state.status).toBe('completed');
    expect((partB.state as { output?: string }).output).toBe('ok:search');
  });
});
