# @teros/backend

Teros WebSocket Backend Server

## Overview

WebSocket server that handles real-time communication between clients and AI agents.

## Features

- **Authentication**: Email/password + token-based sessions
- **Channel Management**: Create, list, get details, close channels
- **Real-time Messaging**: Send/receive messages with persistence
- **Typing Indicators**: Real-time typing status
- **Agent Communication**: Agents run in `packages/core` and answer over the same channel

## Architecture

```
WebSocket Server (ws)
├── WsRouter             - Dispatches typed actions (domain.action, e.g. channel.list)
├── handlers/domains/    - One module per domain (channel, app, agent, ...)
├── MessageHandler       - Message send/receive
├── SessionManager       - Active sessions
└── ChannelManager       - MongoDB channel operations
```

## Environment Variables

Copy `.env.example` to `.env` and configure:

```bash
# Server
PORT=10001

# MongoDB
MONGODB_URI=mongodb://localhost:27017
MONGODB_DATABASE=teros
```

Secrets live in `.secrets/` (see `.secrets/README.md`), not in the environment.

## Development

```bash
# Install dependencies (from root)
pnpm install

# Build
pnpm build

# Run in development mode (with hot reload)
pnpm dev:backend

# Run in production mode
pnpm start:backend
```

## Tests that need Mongo

Todo autoplay, task review, system-prompt assembly, and every other backend test that opens a `MongoClient` run against a real server. From the repo root:

```bash
pnpm test:mongo
# one file, from this package:
bash ../../scripts/with-test-mongo.sh bun test tests/unit/todo-autoplay.test.ts
```

The script starts MongoDB 7.0 as a single-node replica set on `127.0.0.1:27019` when `MONGODB_URI` is unset, and uses the server CI already started when the variable is set. Details: `docs/standards/TESTING-STRATEGY.md` (Running the Mongo-backed suites).

## Protocol

Uses `@teros/shared` protocol definitions. Requests are typed actions
(`domain.action`) dispatched by `WsRouter`; the message envelope still uses the
legacy `auth`, `message`, `message_sent` and `typing` types.

See the root README (Development setup) and `packages/shared` for the protocol.

## Database Schema

Collections used:
- `users` - User accounts
- `channels` - Communication channels
- `messages` - Chat messages
- `agent_configs` - Agent configurations
- `apps` - User app instances
