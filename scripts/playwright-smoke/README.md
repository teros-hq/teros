# Platform smoke (Playwright)

End-to-end validation of the real Teros stack. Two layers:

1. **`@playwright/test` suite** (main) — validates the whole platform per domain
   against the live stack, with HTML reporter, fixtures and storageState.
2. **Standalone harness** (`smoke.js` + `lib.js`) — one-command health smoke without
   installing `@playwright/test`; it is also the single source of the Teros login.

## Requirements

1. Stack up: backend `:10001` (`cd packages/backend && pnpm dev`) + Expo `:8081` (`cd packages/app && pnpm web`). Mongo + Qdrant (docker) are usually up.
2. Test users seeded (idempotent): `pnpm smoke:seed`.

## `@playwright/test` suite

```bash
pnpm smoke           # suite completa (incluye @llm con Kimi real)
pnpm smoke:health    # solo @health (~30s sanity)
pnpm smoke:no-llm    # todo menos @llm (sin coste Fireworks)
pnpm smoke:report    # abre el reporter HTML (.report/)
```

Filter by domain: `pnpm smoke --grep "@agents|@projects"`. See the browser: `HEADED=1 pnpm smoke`.

### Coverage per domain (`tests/*.spec.ts`)

| Spec | Tag | What it validates |
|---|---|---|
| `health` | `@health` | app loads (window.teros), sidebar, 0 JS errors |
| `agents` | `@agents` | CRUD + realtime to a 2nd session (agent.created/updated/deleted) |
| `workspaces` | `@workspaces` | create/update/archive + realtime |
| `crossuser` | `@crossuser` | user1→user2 fan-out in the shared workspace |
| `conversations` | `@llm` | real round-trip with Kimi + channel lifecycle (rename/close/reopen) |
| `projects` | `@projects`, `@llm` | board: create-project→task→move→assign + start-task (board runner) |
| `apps` | `@apps` | install→list-tools→grant→permissions→uninstall + executeTool (degradable) |
| `files` | `@files` | fileBrowser write→list + fileShare publish→get→unshare |
| `voice` | `@voice` | channel.transcribeAudio with a minimal WAV (degradable) |
| `composer` | `@composer`, `@llm` | **real UI interaction** of the InputComposer: typing+Enter sends, drafts that persist on reload (per channelId) and are not carried between channels, native file chooser |

### Design principles (why it is like this)

- **`window.teros` is the locator.** RN-Web has no ARIA roles (`<Image>`→div, button→TouchableOpacity), so state assertions go against the live API via `page.evaluate`, not against the DOM. Web-first assertions (`toBeVisible`) are reserved for login/render. Types in `helpers/teros-global.d.ts` (verified client signatures).
- **Exception: real UI interaction** (`composer`). When what is validated IS the browser interaction (textarea, Enter, drafts, file chooser), the spec drives the real DOM. Since RN-Web buttons are icon-only without text/aria, the anchors are **testIDs** added to the component (`composer-input/-attach/-send`) — `data-testid` on web, inert at runtime. The *data setup* still goes through `window.teros` (create/open the channel); only the *interaction* goes through the UI.
- **Realtime = WS event.** The recorder (`installEventRecorder`) records the events the client forwards; `waitForEvent` polls the buffer. Pattern: `clearEvents(observador)` → action on the actor → `waitForEvent(observador, {type})` + re-list (consistency). `clearEvents` avoids false positives (buffer shared with `workers:1`).
- **storageState** (login once in the `setup` project) with a fallback to full login if the session does not rehydrate. The login (`helpers/login.ts`) is deterministic: if the context starts with a persisted session, it clears it so it always authenticates as the requested user.
- **@llm with the `teros`/Kimi provider** (credential-free, Fireworks system secret): loose assertions (role assistant + non-empty text, never exact text), generous timeouts, `retries: 2` in CI. Excludable with `pnpm smoke:no-llm`.
- **Degradable, not false red.** What depends on optional infra (on-demand MCA containers, STT) does `test.skip(condición, razón)` when it is not available in the environment, leaving the reason in the report.

### Adding a domain

Create `tests/<dominio>.spec.ts` importing `{ test, expect } from '../fixtures'` and the helpers from `../helpers/teros`. Available fixtures: `terosPage` (user1), `secondUser1Page` (2nd user1 session, realtime), `user2Page` (crossuser), `seed`, `capturedErrors(page)`. If you use a new `window.teros` API, add its signature to `helpers/teros-global.d.ts`. Zero changes anywhere else.

## Release regression 2026-06-11 (TER-550)

E2e coverage of the fixes from the 11-jun deployment. Every spec is **mutation-verified**
(green→red→green: revert the fix in the code → the spec goes red →
revert → green). New specs (all additive on the existing harness):

| Spec | Tag | Bug(s) | What it proves (mutation) |
|---|---|---|---|
| `security` | `@security` | #210/#211/#173/#174/#153/#158 | 8 cross-workspace authz/IDOR cases (project/agent/app/skill/scheduler/board/set-channel-project/agent read) |
| `security-authz` | `@security` | #173/#210/#172/#211 | skill.get/list/create, project.list, file.share WS, admin gates (update-core/update-mca/list-all-mcas) |
| `security-prompt-injection` | `@security` | #208 | skill.create rejects invisible/bidi Unicode + content >256 KiB |
| `security-lockout` | `@security` | #157 | after an expired lockout, one failure does NOT re-lock (counter→1, correct password gets in) |
| `scheduler` | `@security` | #174 | create-recurring-task ownership + malformed channelId (INVALID_INPUT) |
| `board-actions` | `@infra` | #158 | board.move-my-task registered (happy-path + guard NOT_FOUND≠UNKNOWN_ACTION) |
| `chat-transport-error-code` | `@security` | #238 | the WS transport preserves `error.code` (FORBIDDEN) in the 3 admin gates |
| `chat-i18n-providers` | `@security` | #239 | My Providers window in es-ES (badge 'Activo', 'N modelo(s)', no English) |

New helpers (Phase 0): `helpers/db.ts` (Mongo: `ensureLockoutUser`/`setIdentityLockState`/
`getIdentityLockState`, for state without a WS surface) and `rawWsLogin` in `helpers/teros.ts`
(throwaway WS auth handshake without touching the page session).

### Covered in its deterministic layer (not e2e — why)

Policy (testing best practice for LLM flows, verified): **deterministic logic**
is tested in its layer (unit/render, mutation-verified); a **binary e2e gate
on a stochastic LLM decision** (the agent deciding to call a tool,
delegate, retry) is a flakiness anti-pattern. These bugs already have their biting net
in the right layer — a browser spec here would be fragile and redundant:

| Bug | Layer | Test (mutation-verified) |
|---|---|---|
| #225 permissions on disconnect | backend unit | `packages/backend/tests/unit/permission-disconnect-leak.test.ts` (13 tests, 3 layers, real SessionManager) |
| #164 turn cancel/interrupt | core unit | `packages/core/src/conversation/{TurnDriver,ChannelWorker,ChannelWorkerRegistry}.test.ts` |
| #163 orphan tool_use in the OAuth adapter | core unit | `packages/core/src/llm/AnthropicOAuthAdapter.test.ts` (throw INV-1 vs silent skip) + `conversation/synthesizeOrphans.test.ts` (upstream remediation) |
| #166/#212 rate-limit 429 | core unit | `packages/core/src/errors/AgentError.test.ts` (`fromAnthropicError` → `isRateLimit`/`retryAfterSecs`, with a real SDK `APIError`) |
| #226 EventBubble sub-channel | app render | `packages/app/src/components/chat/bubbles/EventBubble.render.test.tsx` (shape-agnostic, 11 branches) |
| #223 listener leak in useChatChannel | app render | `packages/app/src/hooks/chat/useChatChannel.render.test.ts` |
| #221 RootErrorBoundary | app render | `packages/app/src/components/RootErrorBoundary.render.test.tsx` |
| #222 backend Sentry context | backend unit | `packages/backend/tests/unit/sentry.test.ts` (real AsyncLocalStorage, concurrent leak) |
| #218 /health Mongo-down (503) | backend unit | `packages/backend/tests/unit/health.test.ts` (503/degraded contract; the real 200/ok is covered by `health.spec.ts` e2e) |
| #168/#209 image/document SSRF | core unit | `packages/core/src/llm/{ImagePipeline.ssrf,safe-fetch,DocumentExtractor}.test.ts` |

> Why not e2e: the local @llm stack does not process turns reliably (`Could not resolve
> config for agent`), and there is no deterministic trigger for the permission flow
> (`app.execute-tool` executes directly, with no agent and no permissions), so an e2e of these
> bugs would depend on Kimi deciding a specific action — flaky by construction.

### Irreducible — no browser surface (documented, NOT a spec)

- **deploy-prod.yml #219** and **PM2 readiness #220**: a browser cannot exercise a
  GitHub Actions workflow nor `process.send('ready')`. Already covered in their layer (#219:
  unit/integration of `wait-for-health.mjs`+`rollback.sh`; #220: unit of the bootstrap).

### Phase 2 — MCA connectors → Jairo's scope (TER-395)

feedback token #235, holded/datetime/playwright/discord #236, kelify/admin #237, board-tools
#153, OAuth refresh #154/#169, MCA hot-reconnect #167: MCA testing is Jairo's scope
(TER-395), not this suite's. They remain his responsibility; they are not TER-550 debt.

### Related — hotfix TER-551 (separate branch)

The IDOR in `POST /api/share` (#172 closed the WS path but not the HTTP one the frontend uses)
is fixed in **TER-551 / PR #244** with its own spec `security-share-http.spec.ts`
(mutation-verified e2e). It lives on the `TER-551/fix-share-http-authz` branch, not here.

## Standalone harness (`smoke.js` / `lib.js`)

A health shortcut that does **not** require `@playwright/test` (it uses `playwright` directly):

```bash
node scripts/playwright-smoke/smoke.js            # health (~30s)
node scripts/playwright-smoke/smoke.js --full --headless --user=user2
```

Exit `0` green · `1` some check failed · `2` stack unavailable. `lib.js` is the source
of the Teros login + RN-Web gotchas (the suite ports that login to `helpers/login.ts`).

> `run.js` is the historical realtime smoke (TER-304). Its coverage now lives in the suite
> (`agents`/`workspaces`/`crossuser`); it is kept as a standalone reference.

## Notes

- The E2E specs (setup+act+assert of a full cycle) exceed Biome's 50-line limit
  — they are benign warnings, not errors.
- Network 404s (local avatar) are reported as ⚠️ and do not fail; console/page JS errors do.
