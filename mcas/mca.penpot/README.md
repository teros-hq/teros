# mca.penpot

Teros MCA that exposes the **[official Penpot MCP server](https://help.penpot.app/mcp/)** to your agents, so they can read and change the design file you have open in Penpot.

It is a pure MCP client over **Streamable HTTP** — handwritten with `fetch`, no SDK, no new dependencies (JSON-RPC 2.0 over POST, SSE replies, coded errors), adapted to how Penpot actually behaves.

---

## The one thing to understand before installing

The Penpot MCP server **does not read files through a REST API**. It relays every tool call over a WebSocket to the **Penpot MCP plugin running inside your browser tab**:

```
Teros agent → mca.penpot → Penpot MCP server (HTTPS) → WebSocket → Penpot MCP plugin (your tab) → your design file
```

What that means in practice:

| Operation | Needs a browser tab with Penpot open? |
|---|---|
| `penpot-status` | No |
| `penpot-list-tools` | No |
| `penpot-overview` | No — served by the MCP server itself |
| `penpot-api-info` | No — served by the MCP server itself |
| `penpot-export-shape` | **Yes** |
| `penpot-execute-code` | **Yes** |
| `penpot-call` (for a plugin-dispatched tool) | **Yes** |

So the integration is **interactive**: it works while you have the design file open and the plugin connected. If the tab is closed, asleep or frozen, tool calls fail with `PLUGIN_NOT_CONNECTED` and a message telling the agent exactly what to ask you to do.

MCP always acts on the **page focused in the active tab**, and only one tab can hold MCP at a time.

---

## Setup

### 1. Enable MCP in Penpot and generate a key

1. Open Penpot → **Your account → Integrations → MCP Server**.
2. Turn the **Status** toggle on.
3. Generate the **MCP key** when prompted. **It is shown once** — copy it now; treat it like a password.
4. Copy the **server URL** shown there. It already contains your key as `userToken`, e.g. `https://design.penpot.app/mcp/stream?userToken=…`.

### 2. Install this app in Teros and paste the secrets

| Secret | Required | What to put in it |
|---|---|---|
| `PENPOT_MCP_TOKEN` | **yes** | The MCP key from step 1. |
| `PENPOT_MCP_URL` | no | Only for a **self-hosted** Penpot. Default is `https://design.penpot.app/mcp/stream`. You can paste either the bare endpoint or the full URL from Penpot (with `?userToken=…`) — the MCP key is not appended twice if it is already there. |

### 3. Connect the design file

In Penpot, open the file you want the agent to work on, then **File → MCP Server → Connect**. The plugin status should read **Connected**. Keep that tab open.

### 4. Verify

Ask the agent to run `penpot-status` (should show 4 tools and the server instructions), then `penpot-overview` (proves a file is actually reachable), and only then move on to reading or modifying the design.

> **Self-hosting?** The same MCP server ships in the Penpot repo. Run it locally with `npx -y @penpot/mcp@latest` (MCP on `http://localhost:4401/mcp`, plugin server on `:4400`) and point `PENPOT_MCP_URL` at it. Local mode is the only mode that has filesystem access — see the next section.

---

## Hosted vs local: the tool set is different

Verified on 2026-11-16 against both deployments:

| Tool | Hosted (`design.penpot.app`) | Local (`npx @penpot/mcp`) |
|---|---|---|
| `execute_code` | ✅ | ✅ |
| `high_level_overview` | ✅ | ✅ |
| `penpot_api_info` | ✅ | ✅ |
| `export_shape` | ✅ | ✅ |
| `import_image` | ❌ **absent** | ✅ |

`import_image` takes a **local file path**, and the hosted server has no filesystem access, so it simply is not registered there. That is why this MCA ships **no** `penpot-import-image` wrapper: it would be dead weight for the default setup and would suggest a capability that does not exist remotely. If you run the server locally, reach `import_image` through `penpot-call`.

For the same reason, `export_shape` on the hosted server cannot write to a path — it returns the image bytes. This MCA persists them into the platform object store and returns a permanent URL plus an attachment, so exports survive the session.

---

## Tools

| Tool | Read-only | Upstream | Notes |
|---|---|---|---|
| `penpot-status` | ✅ | `initialize` + `tools/list` | Server reachable? protocolVersion, serverInfo, tool count, server `instructions`. **Does not** validate the key or prove a file is attached. |
| `penpot-list-tools` | ✅ | `tools/list` | Names, descriptions, optional full `inputSchema`. The set changes between versions — `capabilities.tools.listChanged` is `true`. |
| `penpot-overview` | ✅ | `high_level_overview` | Read this first in any session. Also the cheapest way to find out whether a file is actually attached. |
| `penpot-api-info` | ✅ | `penpot_api_info` | Plugin API docs for a type / member (`Board`, `Text`, `Fill`, `ImageData`, `Penpot`…). |
| `penpot-export-shape` | ✅ | `export_shape` | PNG or SVG. `shapeId` accepts a real id, `"page"` or `"selection"`. `mode: "fill"` is PNG-only. |
| `penpot-execute-code` | ❌ | `execute_code` | **Runs arbitrary JS against your open file** — creates, renames, restyles, deletes. The agent is told to describe the change first. |
| `penpot-call` | ❌ | any | Escape hatch, validated against `tools/list`. Not read-only because it can reach `execute_code`. |
| `-health-check` | ✅ | — | SDK contract. Live `initialize` + `tools/list`. |

---

## Error codes

| Code | Meaning |
|---|---|
| `AUTH_REQUIRED` | `PENPOT_MCP_TOKEN` missing, or the server received no `userToken`. |
| `AUTH_INVALID` | The server rejected the key (expired — Penpot keys expire). |
| `PLUGIN_NOT_CONNECTED` | **The most common one.** The MCP server is fine but no browser tab is attached. The message tells the agent to ask you to open/focus the file and run File → MCP Server → Connect. |
| `TIMEOUT` | Our client timeout (180 s for tool calls, above upstream's 120 s `PENPOT_MCP_TOOL_TIMEOUT_S`). |
| `NOT_SUPPORTED` | This deployment does not expose that tool (e.g. `import_image` on the hosted server). |
| `NOT_FOUND` | Unknown shape id or API type. |
| `BAD_REQUEST` | Invalid arguments, locally or upstream. |
| `DEPENDENCY_UNAVAILABLE` | Network failure, or a dead MCP session that could not be recovered. |
| `UPSTREAM_ERROR` | The plugin reported an error while running the operation. |

---

## Implementation notes

### Failure detection does not use `isError`

Penpot never sets `isError` on a `tools/call` result. A failure is a perfectly normal `HTTP 200` whose text content starts with `Tool execution failed: Error: …`. The client classifies on that prefix, then maps the plugin's own wording to codes:

- `No Penpot plugin instances are currently connected…`
- `No Penpot instance connected for user token…` (also what a bad key looks like)
- `…appears to be suspended` / frozen tab
- `…timed out after N seconds`

Each one becomes `PLUGIN_NOT_CONNECTED` or `TIMEOUT` with a **hint that says what to do**, never a raw upstream string returned as if it were data.

### The key is not validated by `initialize`

A wrong `userToken` gets a completely happy `initialize` and `tools/list`. The failure only appears when a task is dispatched to the plugin. That is why `penpot-status` reports reachability and never claims your credentials are valid.

### Session handling

The hosted endpoint is **stateless**: `initialize` returns no `mcp-session-id`, so every call is an independent POST. The local server **does** issue a session id and answers `HTTP 400 / -32000 "Server not initialized"` for an unknown one. The client therefore treats the session id as optional, caches it when present, applies a 65-minute TTL (upstream expires sessions at 60), and on a dead session re-initializes **once** and retries — never in a loop.

The dead-session signals it recognises: `-32000` with "not initialized" (what the local server actually sends), `-32001` "session not found", and bare `HTTP 404`.

### Token handling

The MCP key travels as the `userToken` **query parameter**, so it is part of the URL. Every error string and log line goes through `redact()`, and only a `len<size>:<hash>` fingerprint is ever logged.

---

## Development

```bash
cd mcas/mca.penpot
bun test                                     # transport/classification tests, no network
../../node_modules/.bin/tsc --noEmit -p .     # typecheck
bun scripts/live-check.ts                    # live probe against the configured endpoint
bun scripts/live-check.ts --local            # …against http://localhost:4401/mcp
```

`scripts/live-check.ts` reads the key from `.secrets/mcas/mca.penpot/credentials.json` in the repo root, prints only a fingerprint and coded error codes, and walks: `initialize` → `tools/list` → a plugin-dispatched call (expects `PLUGIN_NOT_CONNECTED` with no tab open) → a server-side call that must succeed → a bogus key → an unreachable endpoint.

Regenerate `tools.json` after changing tool definitions:

From the repo root:

```bash
bun scripts/generate-mca-tools.ts mca.penpot
```

## Troubleshooting: two behaviours that look like bugs (and are not)

Both were observed live on 2026-11-16 against a real file. Neither is an mca.penpot bug.

### 1. The first call after an idle tab says `PLUGIN_NOT_CONNECTED` — retry once

The plugin's heartbeat goes stale while the Penpot tab sits in the background. So the **first** tool call after an idle period can fail with `PLUGIN_NOT_CONNECTED` / "the tab appears to be suspended" **even though the plugin is connected**, and the very next call succeeds.

- **Agent:** retry the exact same call **once** before concluding the plugin is down. That is why the `PLUGIN_NOT_CONNECTED` hint says so.
- **User:** if it only fails on the first call after a pause, nothing is broken — just look at the tab (bringing it to the foreground refreshes the heartbeat).

This MCA deliberately does **not** retry automatically inside the client. A silent retry that turns a real disconnection into a delayed, confusing failure is worse than an honest error the agent can act on.

### 2. `export_shape` with `shapeId: "page"` on an empty page fails upstream

Exporting the whole page needs the page to have **visible bounds**. On a page with no content (or only content that renders outside the viewport) Penpot itself fails, with a `:server-error` whose hint is:

```
locator.waitFor: Timeout 10000ms exceeded ... #screenshot-<root id> ... hidden <svg width=0.01 height=0.01>
```

This surfaces as `UPSTREAM_ERROR` (status 500), which is correct: nothing was exported, no object was stored. What to do:

- Pass a **specific `shapeId`** instead of `"page"`. A single shape always has bounds.
- Use `penpot-execute-code` to list the shapes on the page first, then export the one you care about.
- Only use `"page"` once the page actually has visible content.

---

## Known limitations

- **Interactive only.** There is no headless mode: without a browser tab holding the design file there is nothing to read or write. This is a Penpot design constraint, not an MCA one.
- **A background tab needs one retry.** The first call after the tab has been idle can report `PLUGIN_NOT_CONNECTED` while the plugin is actually connected — see the troubleshooting section above.
- **Page export needs content.** `export_shape` with `shapeId: "page"` fails upstream on an empty page; export a specific shape instead.
- Hosted mode has no `import_image` and cannot export to a local path.
- The MCP key expires; when it does, regenerate it in Penpot and update `PENPOT_MCP_TOKEN`.
- This MCA is `multi: false` — one Penpot account per installation.

## Verification status

Tested against the hosted endpoint (`https://design.penpot.app/mcp/stream`) with a
real MCP key: `initialize`, SSE parsing, `tools/list`, server-side and
plugin-dispatched calls, coded errors, and create/read/mutate/export/delete on a
real file. The success wire formats are pinned in
`test/penpot-mcp-client.test.ts`, so a refactor cannot silently break them.

Create, read, mutate, export and delete all work end-to-end against a real file
(the literal `execute_code` envelope and the `export_shape` result shape are
pinned in the same test).
