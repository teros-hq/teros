# LLM cassettes — deterministic replay (`@llm`)

`llm.json` holds the **recorded** LLM responses (Kimi/Fireworks) that the E2E job replays in
CI via `TEROS_LLM_REPLAY` (a `MockLLMAdapter`, see `packages/core/src/testing/LLMRecorder.ts`).
The mock does NOT call the real provider → the `@llm` specs run **deterministic, with no API key, no
cost, no flakiness**. In CI a **dummy** API key is enough (the `teros` provider resolves, but the
mock ignores the value); the E2E job writes it itself.

Matching is by the **replay key** (`replayKey` in `LLMRecorder.ts`): the conversation as
the user and the agent wrote it (role, text, tool calls with their input), without the `systemPrompt`,
without the tool catalog and without the synthetic parts (the `[Current Context]` with channel and time). In the
remaining text, volatile tokens are normalized: prefixed IDs (`ch_…`, `task_…`), dates and times,
and the origin of the URLs (the server where it was recorded vs `http://localhost:3000`). That way a change in
`tools.json`, in the system prompt or in the order of the suite (which shifts the seeded `channelId`s) does not
invalidate the cassettes. If two cassettes produce the same key, the one recorded later wins.
If the input changes, the replay **throws** (it does not silently return the wrong cassette). Each event
stores its real `delay` → the replay reproduces the pace (needed for the Stop button); the
`MockLLMAdapter` respects `options.signal` to reproduce cancellation.

**The Stop test cassette ("Cuenta del 1 al 40 despacio" — count slowly from 1 to 40) is SYNTHETIC**: when recording it, the test itself
cuts the turn → the `RecordingLLMAdapter` captured 0 events (useless for reproducing a turn
in progress). It was replaced by a turn that counts 1..40 (81 events with delay) so that it lasts long
enough, the StopButton appears and the test cancels it. It verifies the Stop MECHANISM (it appears +
cancels), not the LLM content. When re-recording, re-inject this cassette (it is not recorded on its own).

## Re-recording (when the prompts or the `@llm` specs change)

Locally, with the containerized stack + a **real** Fireworks key:

1. Real key in `.secrets-ci/system/fireworks.json`: `{"apiKey":"fw_..."}` (restore the dummy at the end).
2. Recording override (`TEROS_LLM_RECORD` > `TEROS_LLM_REPLAY`). Determinism
   (`TEROS_DETERMINISTIC`/`SEED`/`EPOCH`) already comes from `docker/compose/e2e.yml`, so record and replay
   share the SAME context → the recorded hash == the one the replay computes:
   ```yaml
   # /tmp/dc-record.yml — paths absolutos para que el volumen persista al host
   services:
     backend:
       environment:
         TEROS_LLM_RECORD: /app/scripts/playwright-smoke/recordings/llm.json
       volumes:
         - /ABS/PATH/scripts/playwright-smoke/recordings:/app/scripts/playwright-smoke/recordings
   ```
3. `docker compose -f docker/compose/test.yml -f docker/compose/e2e.yml -f /tmp/dc-record.yml up -d --build`
4. `bun run src/scripts/sync-mcas.ts` + `sync-models.ts` + `node scripts/playwright-smoke/seed.mjs`.
5. **Record with the FULL SUITE — NOT `--grep "@llm"`**:
   `docker compose ... exec -T -w /app browser pnpm smoke` → records to `llm.json`.
6. **Re-inject by hand** the synthetic Stop test cassette (it is not recorded on its own, see above):
   a `python3` script that finds the cassette whose last user-message contains `"Cuenta del 1 al 40"` and
   replaces its `events` with the 81 synthetic ones (1..40) + `response.content` with the counter text.
7. Restore the dummy key in `.secrets-ci` and commit the updated `llm.json`.

> **Contract (throw-on-miss):** the match by replay key is EXACT. If what the user or
> the agent say in a conversation changes (the text of a spec, the prompt of an internal call such as the welcome
> letter), the replay **throws** with the expected key and the available ones: it is time to re-record. There is no
> fallback that returns the cassette of another conversation.
