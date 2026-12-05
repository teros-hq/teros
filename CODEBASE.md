# Teros codebase map

Where each part of Teros lives, so you can answer "where do I change X" without searching
the whole tree. Paths are relative to the repository root. A test keeps this file honest:
every path in backticks must exist, and every top-level folder of `packages/backend/src`
and `packages/app/src` must be named here (`tests/unit/docs/codebase-map.test.ts`).

## Where do I change…

| I want to change… | Look here |
|---|---|
| The colors of the interface (backgrounds, surfaces, text, borders), light and dark | `packages/app/src/components/mca/primitives/colors.ts` — `surfaceDark` / `surfaceLight`, read everywhere through `useColors()` |
| The design-system tokens of the newer DS components (`TerosButton`) | `packages/app/src/components/ui/teros-tokens.ts` (generated; regenerate, do not hand-edit) |
| The Tamagui themes | `packages/app/tamagui.config.ts` — only a few components read them; changing them does **not** recolor the main interface |
| The loading screen shown before the app starts, the page title, the service worker | `packages/app/public/index.html`, `packages/app/public/sw.js` |
| A text the person reads (any language) | `packages/app/src/i18n/locales/` (`en-US.json`, `es-ES.json`, `ko-KR.json`), loaded by `packages/app/src/i18n/index.ts` |
| The chat composer (where the person types) | `packages/app/src/components/InputComposer.tsx`, `packages/app/src/components/chat/ChatView.tsx` (placeholder key `typeMessageTo`) |
| A window (chat, Setup, apps, tasks, terminal…) | `packages/app/src/windows/<Name>Window/` — one folder per window, registered in `packages/app/src/windows/index.ts` |
| The left navigation rail | `packages/app/src/components/navbar/` |
| What `/health` answers | `packages/backend/src/bootstrap/health.ts` |
| A Setup row (email, sign-in, voice notes, telemetry…) | `packages/backend/src/services/setup/` (`forms.ts` for the fields, `setup-service.ts` for save/test/clear), the window in `packages/app/src/windows/SetupWindow/` |
| An action the app sends over the WebSocket | `packages/backend/src/handlers/domains/<domain>/index.ts` — each domain registers its actions; discovered by `packages/backend/src/ws-framework/discover-handlers.ts` |
| An HTTP route | `packages/backend/src/routes/` (for example `admin-routes.ts` holds `POST /admin/restart`) |
| What an agent is told (system prompt, skills, app instructions) | `packages/backend/src/services/model-service.ts`, base prompts in `packages/backend/src/prompts/` |
| An app's tools (Gmail, GitHub, Teros Admin…) | `mcas/<app id>/` — `manifest.json` (identity, permissions, secrets), `tools.json` (tool definitions), `src/` (code), `i18n/`, `static/`; for example `mcas/mca.teros.admin.community/tools.json` |
| Making a change take effect (reload) | Teros Admin's reload, `mcas/mca.teros.admin.community`; see Developer Mode below |
| How apps are started and called | `packages/backend/src/services/mca-manager.ts` and `mca-manager.tools.ts`; catalogue and installs in `packages/backend/src/services/mca-service.ts` |
| A model provider (Anthropic, OpenAI, Helmcode…) | `packages/backend/src/models/providers/`, adapters in `packages/core/src/llm/` |
| A database collection or index | `packages/backend/src/db/collections.ts`, `packages/backend/src/db/indexes.ts`; data migrations in `packages/backend/src/migrations/` |
| A setting stored as a secret file | `packages/backend/src/secrets/` (`secrets-manager.ts`), files under `.secrets/system/` |

## Repository

| Path | What it is |
|---|---|
| `packages/backend` | The server: WebSocket API, HTTP routes, agents, apps, the container agent |
| `packages/app` | The web app (Expo / React Native Web, expo-router) |
| `packages/core` | The agent runtime: LLM adapters, sessions, compaction, tools, prompts |
| `packages/shared` | Types and helpers shared by backend and app (feature flags, editions, manifest schema) |
| `packages/mca-sdk` | SDK the apps in `mcas/` are written with |
| `packages/workflows` | Automate workflow engine |
| `packages/testing`, `packages/mca-testing`, `packages/e2e` | Test helpers, app test kit, end-to-end tests |
| `mcas/` | Every app (MCA) Teros offers, one folder each |
| `docker/` | Scripts to start, stop, update and inspect an install (`start.sh`, `stop.sh`, `update.sh`, `logs.sh`) and the app runtime images (`docker/images/mca-runtime`) |
| `docker-compose.yml` | The install: backend, container agent, web app, MongoDB, Qdrant |
| `tests/unit` | Repository-level tests (compose files, scripts, this map) |

## Backend — `packages/backend/src`

| Folder | What lives there |
|---|---|
| `packages/backend/src/auth` | Sign-in, sessions, identities, per-user encrypted credentials (`auth-manager.ts`) |
| `packages/backend/src/bootstrap` | Server start: wiring of every service (`server-bootstrap.ts`), HTTP server, `/health` |
| `packages/backend/src/container` | Dependency container used at bootstrap |
| `packages/backend/src/db` | Collections, indexes, helpers |
| `packages/backend/src/handlers` | WebSocket and HTTP handlers; `handlers/domains/` holds one folder per domain of actions |
| `packages/backend/src/lib` | Small shared utilities (logger, audit log, self-restart, …) |
| `packages/backend/src/mca-actions` | Backend actions apps may call |
| `packages/backend/src/migrations` | Data migrations, applied at start |
| `packages/backend/src/models` | Model catalogue and provider definitions |
| `packages/backend/src/prompts` | Base prompts of agents |
| `packages/backend/src/routes` | HTTP routes (admin, OAuth callbacks, terminal, files) |
| `packages/backend/src/scripts` | Command-line scripts (`create-user.ts`, `sync-mcas.ts`, migrations) |
| `packages/backend/src/secrets` | Secrets and install settings |
| `packages/backend/src/services` | The business logic: channels, agents, apps, setup, billing, local services, Developer Mode (`services/devmode/`) |
| `packages/backend/src/session` | Conversation session store on MongoDB |
| `packages/backend/src/types` | Database and domain types |
| `packages/backend/src/utils` | URL and misc helpers |
| `packages/backend/src/ws-framework` | WebSocket router and handler discovery |

Entry points: `packages/backend/src/index.ts` (server), `packages/backend/src/container-agent.ts` (the container agent, which starts app containers).

## Web app — `packages/app/src`

| Folder | What lives there |
|---|---|
| `packages/app/src/windows` | Every window, one folder each |
| `packages/app/src/components` | Shared components; `components/mca/` renders app tool calls; `components/mca/primitives/colors.ts` is the palette |
| `packages/app/src/store` | Zustand stores (auth, chat, workspace, tiling, feature flags, …) |
| `packages/app/src/services` | Clients of the backend API |
| `packages/app/src/hooks` | React hooks |
| `packages/app/src/i18n` | Translations in use (`i18n/locales/`) |
| `packages/app/src/locales` | Older English/Spanish strings still read by two screens through `packages/app/src/lib/i18n.ts` |
| `packages/app/src/lib` | Helpers |
| `packages/app/src/config` | Runtime config, edition, legal links |
| `packages/app/src/contexts` | React contexts (voice session) |
| `packages/app/src/data` | Static data (academy catalogue, agent personalities) |
| `packages/app/src/styles` | Shared visual effects |
| `packages/app/src/types` | Type declarations |
| `packages/app/src/changelog` | What's New entries |
| `packages/app/src/editor-bundle`, `packages/app/src/terminal-bundle` | Separately built bundles for the code editor and the terminal |
| `packages/app/src/test`, `packages/app/src/__tests__`, `packages/app/src/__harness__` | Render tests and their harness |

Routes (expo-router) live in `packages/app/app/`; the root layout is `packages/app/app/_layout.tsx`.

## Developer Mode

When Developer Mode is on, the install folder is a git checkout of this source and Teros runs from it.

| Path | What it is |
|---|---|
| `docker/compose/dev.yml` | The Developer Mode overlay: the backend and container agent run the source copy, the web app runs the Expo dev server, a git keeper and Teros Remote run beside them |
| `docker/devmode/` | Its scripts: `enable.sh` / `disable.sh`, the start wrapper (`start.sh`), the git keeper (`keeper.sh`), the web dev server (`web.sh`), Teros Remote (`remote.sh`) |
| `data/devmode/state` | Shared state (created by `enable.sh`): last version that started, last way back, reload request |
| `packages/backend/src/services/devmode/` | What the backend does in Developer Mode (state, way-back notice, Teros Remote pairing) |
| `mcas/mca.teros.admin.community` | Teros Admin: reload, catalogue sync, status, Setup |
| `mcas/mca.teros.remote` | Teros Remote: bash and files on the source copy |

How a change takes effect:

- **Web app**: saved files show in the open page within seconds; no reload.
- **Backend, shared packages, apps**: commit, then ask Teros Admin to reload. The backend restarts on the code in the copy; app containers start again on their next use.
- **Dependencies** (`package.json`, `pnpm-lock.yaml`): installed by the web dev server's container on the next reload; never run `pnpm` with tools outside the Developer Mode containers.
- **Container agent** (`packages/backend/src/container-agent.ts` and what it imports): a reload does **not** restart it; a person restarts it (`docker compose restart container-agent`).
- **A change that does not start**: after a few failed starts Teros goes back by itself to the last version that started, keeps the failed change in a branch `teros-failed/<UTC time>`, and tells the conversation that asked for the reload.

## Tests

| What | Command |
|---|---|
| Repository tests | `bun test tests/unit/` |
| Backend unit tests | `bun test packages/backend/tests/unit/` (some need `MONGODB_URI`) |
| Web app render tests | `pnpm --filter @teros/app test:render` |
| Developer Mode shell tests | `sh docker/tests/devmode-keeper.test.sh` (and the other `devmode-*.test.sh`) |
