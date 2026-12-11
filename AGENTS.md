# Agent Instructions — Teros

Short guide for coding agents (and people) working in this repository.

## Find your way

- **`CODEBASE.md`** is the map: where each part of Teros lives and where to change what.
  Read it before searching the tree. A test keeps it current
  (`tests/unit/docs/codebase-map.test.ts`); if you add a top-level folder under
  `packages/backend/src` or `packages/app/src`, name it there.

## Run Teros

- Install and run: `curl -fsSL https://get.teros.ai | bash` (Docker), or from a checkout
  `./docker/start.sh`; stop with `./docker/stop.sh`, follow logs with `./docker/logs.sh`,
  update with `./docker/update.sh`.
- Local development without Docker: `pnpm install`, then `pnpm dev:backend` and
  `pnpm dev:app`.

## Check your change

- Unit tests: `pnpm test:unit` and `pnpm test:backend:unit` (both run with `bun test`).
- Integration tests need the test stack: `pnpm test:integration`.
- Lint and format: `pnpm lint` (Biome); `pnpm lint:fix` to apply fixes.
- Run the tests that cover what you touched before you commit.

## Commits

- One logical change per commit, message on one line: `type: description`, imperative,
  in English (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`).
- Pull requests go to `main`; first-time contributors sign the CLA and add themselves to
  `CONTRIBUTORS.md` (see `CONTRIBUTING.md`).

## Developer Mode

When the install runs in Developer Mode, Teros runs from this checkout and can change
itself:

- A change takes effect when you **reload** with the Teros Admin app
  (`mcas/mca.teros.admin.community`); the conversation continues after the restart.
- The web app is the Expo dev server: changes under `packages/app` show without a reload.
- If the new code does not start, Teros **goes back by itself** to the last version that
  started and keeps the failed change in a `teros-failed/<time>` branch; commit your work
  before a reload.
- Dependencies are installed inside the Developer Mode containers, never with the host's
  tools.
- The **container agent is not restarted** by a reload: a change to it needs a manual
  `docker compose restart container-agent`.
- See `docker/compose/dev.yml` and `docker/devmode/`, and the Developer Mode section of
  `CODEBASE.md`.
