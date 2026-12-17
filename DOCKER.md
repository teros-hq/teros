# Teros with Docker Compose

How the Docker setup in this repository works and how to run it day to day. The README has the
quick start; this page is the reference behind it.

## What runs

| Service | What it is | On the host |
|---|---|---|
| `frontend` | The web app (nginx) | `http://localhost:10002` (`TEROS_APP_PORT`) |
| `backend` | API, uploads (`/static`), OAuth callbacks and the websocket (`/ws`) | `http://localhost:10001` (`TEROS_BACKEND_PORT`) |
| `container-agent` | Starts and stops the app (MCA) containers for the backend through the Docker socket | Compose network only (10011) |
| `mongodb` | MongoDB 7 | Not published (10010 with `TEROS_PUBLISH_DB_PORTS=1`) |
| `qdrant` | Vector store for memory | Not published (10012 with `TEROS_PUBLISH_DB_PORTS=1`) |
| `station` | The Teros Station: runs the Agent Apps (see below) | `http://localhost:10031` (`TEROS_STATION_PORT`) |

The ports live in one block: 10001, 10002 and 10010 to 10013 (10013 is the optional local
Whisper). All of them are bound to `127.0.0.1`. `./docker/ports.sh` is where the block is defined.

The apps (MCAs) run in containers started from the `teros/mca-runtime*` images, which Compose does
not fetch: `./docker/pull-runtimes.sh` pulls them (or builds them with
`./scripts/build-mca-runtimes.sh` when the release tag is not published).

## Start

```bash
cp .env.example .env
printf '{ "masterKey": "%s" }\n' "$(openssl rand -hex 32)" > .secrets/system/encryption.json
./docker/pull-runtimes.sh
docker compose pull
./docker/start.sh
```

`.secrets/system/encryption.json` is required: it encrypts every credential people give Teros, and
the backend refuses to boot without it. Keep a copy: without it the stored credentials cannot be
read. `./docker/start.sh` checks the ports first (it names what holds a taken one and offers the next free
ones, as the README describes) and then runs `docker compose up -d`; plain `docker compose up -d`
starts the same stack without that check.

To run a modified checkout instead of the release images, use `docker compose up -d --build`.
Pin a release with `TEROS_IMAGE_TAG=<version>` in `.env`.

## Agent Apps (the Teros Station)

The Station runs the Agent Apps (spec AASTN) from the backend's image, in every install. It needs
nothing in `.env`: its token is derived from the master key it shares with the backend
(`.secrets/system/encryption.json`), its data goes to the `agentapps` database and its id is
`teros`. `.env.example` lists the variables that change them; `AGENT_APPS_STATION_ID` and
`AGENT_APPS_STATION_DATABASE` must not change once it has started. The browser loads the apps'
pages from `AGENT_APPS_STATION_PUBLIC_URL` (default `http://localhost:10031`, `TEROS_STATION_PORT`).

## Running from source (local development)

`docker/compose/local.yml` runs every process from the checkout instead of the images: the
backend and the Station with `tsx watch`, the container-agent, and the web app with Expo (live
reload), next to `mongodb` and `qdrant`. The Station is always on. Turn it on in `.env`:

```bash
COMPOSE_FILE=docker-compose.yml:docker/compose/local.yml
```

and run `docker compose up -d`. The first start builds a small Node image
(`docker/images/local-node`) and installs the Linux dependencies into volumes (the `deps`
service), so the host's `node_modules` is left alone; later starts skip the install until
`pnpm-lock.yaml` changes. The Expo bundle takes a few minutes the first time.

The app (MCA) containers use the runtime images named after the install
(`<TEROS_INSTALL>/mca-runtime*`): run `./docker/pull-runtimes.sh` once, as for any install, or the
apps fail to start with "pull access denied".

Running it next to another Teros on the same machine: give it its own `TEROS_INSTALL` (container
and network names) and ports (`TEROS_BACKEND_PORT`, `TEROS_APP_PORT`, `TEROS_MONGODB_PORT`,
`TEROS_QDRANT_PORT`, `TEROS_STATION_PORT`). `TEROS_LOCAL_MONGO_VOLUME` names the Docker volume of
the database, to keep the data of an earlier run, and `MONGODB_DATABASE` its name. The comments at
the top of `docker/compose/local.yml` list every variable. This is not Developer Mode
(`docker/compose/dev.yml`), which turns an installed Teros into its own source copy.

## Check that it works

```bash
docker compose ps
curl http://localhost:10001/health
curl http://localhost:10002/health
```

`docker compose ps` shows `(healthy)` once a service is ready. Then open
`http://localhost:10002`.

## Everyday commands

| To | Run |
|---|---|
| Follow the logs (backend, container-agent, frontend) | `./docker/logs.sh` (add service names to choose, for example `./docker/logs.sh mongodb`) |
| Stop Teros and its app containers, keeping the data | `./docker/stop.sh` |
| Update to the latest release and restart | `./docker/update.sh` |
| Restart one service | `docker compose restart backend` |
| Open a shell in a service | `docker compose exec backend sh` |
| Open the database shell | `docker compose exec mongodb mongosh teros` |
| Remove the optional services Teros started (for example Whisper) before deleting an install | `./docker/remove-local-services.sh` |

## Where the data lives

- MongoDB and Qdrant: the Docker volumes `mongodb_data`, `mongodb_config` and `qdrant_data`.
- Uploads, agent files and the workspaces' volumes: `./data` in this folder.
- Credentials: `./.secrets`.

`docker compose down` keeps all of it. `docker compose down -v` deletes the databases: only run it
to start over from nothing.

## Updating from an older release

Use `./docker/update.sh`, not a bare `docker compose pull && docker compose up -d`. It fetches the
latest release, pulls the images and the app runtimes, and restarts. Before the old backend
container is replaced, `./docker/prepare.sh` copies the files that lived inside it (uploads and
the agent apps' objects) into `./data/backend`, which the new compose file mounts; a plain
`docker compose up -d` skips that copy.

What changed since 1.4.8 and may surprise you:

- MongoDB and Qdrant are no longer published on the host (they were on 27017 and 6333). Teros
  reaches them over the Compose network. To inspect them from the host, set
  `TEROS_PUBLISH_DB_PORTS=1` in `.env`: they appear on `127.0.0.1:10010` and `127.0.0.1:10012`.
- The web app and the backend take their ports from `TEROS_APP_PORT` and `TEROS_BACKEND_PORT`
  (10002 and 10001 unless you change them).
- The backend and container-agent containers are named after the install (`teros-backend` and `teros-container-agent` for the first one on a machine; Compose used to name them `teros-backend-1` and so on).

## Troubleshooting

**A port is taken.** `./docker/start.sh` names the process or container that holds it and offers
the next free ports. Set `TEROS_PORT_CONFLICT=next` or `stop` to answer without a terminal, or
change `TEROS_BACKEND_PORT` and `TEROS_APP_PORT` in `.env`.

**The backend does not start.** `docker compose logs backend`. The usual causes are a missing or
empty `.secrets/system/encryption.json` and a `CONTAINER_AGENT_TOKEN` that is empty in `.env`
(`./docker/prepare.sh` writes one when it is empty).

**The web app loads but cannot connect.** Check `curl http://localhost:10001/health`. If the app is
served from another host name, set `APP_URL`, `EXPO_PUBLIC_BACKEND_URL` and `EXPO_PUBLIC_WS_URL` in
`.env` (see the comments there).

**Free disk space.** `docker image prune -a` removes unused images; `docker builder prune -af`
removes build cache. Avoid `docker system prune -a --volumes` on a machine that holds Teros data.

## Where things live

| Path | What it is |
|---|---|
| `docker-compose.yml` | The stack described above. It stays at the root so Compose keeps loading your `docker-compose.override.yml` |
| `docker/compose/auth.yml`, `docker/compose/replset.yml` | Optional overlays on top of `docker-compose.yml`: database authentication, a MongoDB replica set |
| `docker/compose/dev.yml` | The Developer Mode overlay, added by the `docker/*.sh` scripts while Developer Mode is on |
| `docker/compose/test.yml`, `docker/compose/e2e.yml` | The test stack (project `teros-test`) and its E2E overlay, used by CI |
| `packages/backend/Dockerfile`, `packages/app/Dockerfile` | The backend and frontend images Compose uses. The default (last) stage is the published image; the `test` target is the image the test stack builds |
| `docker/images/mca-runtime/` | The default runtime image the apps run in (`teros/mca-runtime`), plus its Kubernetes variant (`Dockerfile.k8s`) |
| `mcas/<app>/docker/` | A runtime image that belongs to one app and travels with it: `mca.teros.bash` (`teros/mca-runtime-bash`, also used by the terminal), `mca.teros.browser` (`teros/mca-runtime-playwright`, also used by Browserbase), `mca.whatsapp` (`teros/mca-runtime-whatsapp`) |
| `docker/images/railway/` | A separate all-in-one image (backend, web app and nginx in one container) for platforms that run a single container; Compose does not use it |
| `docker/images/test/` | An idle test-runner image with only the backend workspaces; nothing in the repo builds it today |
| `docker/*.sh`, `docker/devmode/`, `docker/updater/`, `docker/mongo-init/`, `docker/tests/` | The helper scripts above, Developer Mode, the updater image, the MongoDB user setup and the tests of these scripts |

## Compatibility paths

These files moved in the first release after v1.6.1. The old paths stay as symlinks so an install that updates from v1.6.1 keeps working while its old scripts and old container agent still use them. v1.6.1's `docker/update.sh` jumps straight to the newest release, so they cannot go after a fixed number of releases. They are removed once no installs remain on v1.6.x or older (judged from telemetry), in a dedicated PR whose release notes tell stragglers to re-run the update if it stops halfway and to update a hand-set `COMPOSE_FILE`.

| Old path (symlink) | Points to | Kept for |
|---|---|---|
| `docker-compose.dev.yml` | `docker/compose/dev.yml` | v1.6.1's `docker/update.sh` with Developer Mode on |
| `docker-compose.auth.yml` | `docker/compose/auth.yml` | a `COMPOSE_FILE` set by hand in `.env` |
| `docker-compose.replset.yml` | `docker/compose/replset.yml` | a `COMPOSE_FILE` set by hand in `.env` |
| `docker/mca-runtime/entrypoint.sh` | `docker/images/mca-runtime/entrypoint.sh` | the v1.6.1 container agent, which bind-mounts it until it restarts |

If you set `COMPOSE_FILE` yourself, point it at `docker/compose/auth.yml` or `docker/compose/replset.yml` before the symlinks go away.
