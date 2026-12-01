# Jira (`mca.atlassian.jira`)

Teros app for **Jira Cloud**: issues, JQL search, projects (versions, components, roles),
users and groups, comments, worklogs, attachments, issue links, reference data,
permission checks and the **Jira Software** Agile API (boards, sprints, backlog) — through the
Atlassian **OAuth 2.0 (3LO)** gateway. 85 tools + a health check; every tool is contract-tested
against a mocked `fetch` (no live Atlassian account was available — see
[What is NOT verified](#what-is-not-verified-live-untested-boundary)).

Source of truth: the official OpenAPI specs
([REST v3](https://dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json),
[Jira Software](https://dac-static.atlassian.com/cloud/jira/software/swagger.v3.json)).
Every URL, query parameter and HTTP method used by a tool was checked against those specs.

## Atlassian shared layer (also used by `mca.atlassian.confluence`)

### 1. Auth block (`manifest.json` → `layers.auth`)

```json
{
  "type": "oauth2",
  "provider": "atlassian",
  "systemSecrets": ["CLIENT_ID", "CLIENT_SECRET"],
  "userSecrets": ["ACCESS_TOKEN", "REFRESH_TOKEN"],
  "authorizeUrl": "https://auth.atlassian.com/authorize",
  "tokenUrl": "https://auth.atlassian.com/oauth/token",
  "scopes": ["offline_access", "…product scopes…"],
  "pkce": false,
  "extraFields": [{ "name": "JIRA_SITE", "type": "text", "required": false }]
}
```

- Jira is `oauth2` only. Atlassian API tokens (Basic auth) would be a second `auth.type` and are not supported.
- `userSecrets` follow the platform convention (clickup, microsoft): `ACCESS_TOKEN` (required by the schema)
  and `REFRESH_TOKEN`. The platform additionally stores `EXPIRY_DATE`, `EMAIL`, `GRANTED_SCOPES` and
  auto-refreshes the token before expiry (5-minute buffer) — the app never refreshes tokens itself.
- **`pkce: false`.** Atlassian 3LO is a confidential-client flow (`client_secret` required); the platform
  sends `client_id` + `client_secret` in the form body for both the code exchange and the refresh
  (`buildTokenRequest`), which is what Atlassian expects. No `access_type=offline` / `prompt=consent`:
  Atlassian issues refresh tokens when the **`offline_access`** scope is requested (it is).
  Atlassian **rotates** refresh tokens; the platform stores the new one (`tokens.refresh_token || current`).
- `extraFields.JIRA_SITE` is an optional free-text field merged into the user secrets (see site decision).
- Confluence uses the same block with its own scopes (see its README).
- **Bitbucket Cloud is different:** see `mca.atlassian.bitbucket`; it uses Bitbucket's own OAuth consumers.

### 2. Platform support

The platform provides the `atlassian` OAuth provider (audience `api.atlassian.com`, `prompt=consent`) in
`packages/backend/src/auth/mca-oauth.ts`.

### 3. Client (`src/lib/jira-client.ts`, reusable file-for-file)

| Concern | Implementation |
|---|---|
| URL building | `apiBase(cloudId, family)` / `buildApiUrl(...)` — the **only** place that builds `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3`, `…/rest/agile/1.0`, `…/rest/software/1.0`. Never the site domain. (Confluence: swap `ex/jira` for `ex/confluence` and the family paths.) |
| cloudId | `listAccessibleSites(token)` → `GET https://api.atlassian.com/oauth/token/accessible-resources`, cached 5 min **per token hash**, sites without any Jira scope filtered out (the endpoint also lists Confluence sites). |
| Site choice | `selectSite(sites, explicit?, pinned?)` — see decision below. Never guesses. |
| Auth failure | 401 → `Atlassian authentication failed (401) … Reconnect your Atlassian account` (`JiraApiError.status = 401`) so the platform shows the auth widget. Missing token → `AUTH_REQUIRED: …`. |
| 403 | Names the missing scope when Atlassian says which (`WWW-Authenticate: …scope="…"` or the body); otherwise says Atlassian did not name one. |
| 429 | Message carries `Retry-After`, `JiraApiError.retryAfter`; **no retry**. |
| Error bodies | `{errorMessages: [], errors: {field: msg}}` parsed and returned verbatim in the message **and** on the error object (`errorMessages`, `fieldErrors`, `rawBody`). Non-JSON bodies are kept raw. |
| Empty 2xx | `{success: true, status}` (204 deletes/edits). |
| Safety | No retries, no fallbacks, no swallowing `catch`; network errors propagate. |

### 4. Multi-site decision: per-call `site` argument + optional pin

One Atlassian token reaches **every site the user approved** (`accessible-resources` returns N sites). Options:
(a) pin one cloudId at setup, (b) per-call `site`.

**Chosen: per-call optional `site` + optional pinned `JIRA_SITE` extra field + auto-selection when there is exactly one.**
Resolution order on every call: explicit `site` argument → pinned `JIRA_SITE` → the only site → otherwise an
error that **lists the sites** (name, URL, cloudId) and asks for `site`. A site reference may be the cloudId,
the site URL/host (`acme.atlassian.net`) or the exact site name.

Why:
- The platform's multi-instance mechanism (`availability.multi: true`) means *one instance per connected
  account/credential set*, not per site: the OAuth consent screen is where the user picks sites, and the platform
  has no post-OAuth step to choose one of several (extraFields are free text, filled before/alongside connect).
  Pinning at setup alone would force a second instance (a second OAuth round-trip with the same account) for every extra site.
- The common case (one site) needs **zero** configuration and zero extra arguments.
- Agents working across sites (staging/production Jira) pass `site` per call; users who want hard isolation pin
  `JIRA_SITE` (then an explicit `site` still wins, but cannot be accidentally omitted).
- An implicit guess among several sites would write to the wrong Jira: explicitly rejected.

Health check and tools share the same selection code. Confluence reuses `listAccessibleSites` / `selectSite` /
`resolveSite` unchanged (rename `JIRA_SITE` → `CONFLUENCE_SITE`).

## Create the Atlassian OAuth app (installer)

1. Go to <https://developer.atlassian.com/console/myapps/> → **Create → OAuth 2.0 integration**, name it (e.g. "Teros Jira").
2. **Authorization → OAuth 2.0 (3LO) → Add / Configure**: set the **Callback URL** to
   `{TEROS_BACKEND_URL}/auth/mca/callback` (the platform computes it from `system.oauth.backendUrl`, or from the request
   host — it must match **exactly**, scheme included, e.g. `https://your-teros.example.com/auth/mca/callback`).
3. **Permissions**: add **Jira API** and configure the classic scopes + the granular Jira Software scopes from the table below
   (the consent screen only offers what you add here). Add **User identity API** (`read:me`): it is requested so the account email is stored.
4. **Settings**: copy **Client ID** and **Secret** into the Teros system secrets `CLIENT_ID` / `CLIENT_SECRET` of `mca.atlassian.jira`.
5. In Teros open the Jira app → **Connect**, approve the site(s). Optional: set `JIRA_SITE` to pin a site.
6. Distribution: for use by anyone other than the app owner, set **Distribution → Sharing** (Atlassian review is not required for private use).

Rotating the secret in the Atlassian console invalidates nothing already issued; **removing a scope there while users hold tokens** makes
those calls fail with a scope error until users reconnect.

## Scopes (and why)

All declared in `manifest.json` (`layers.auth.scopes`) and requested on every connect. Atlassian's spec lists, per operation,
the scope it accepts (granular Jira Software scopes for Agile endpoints, classic scopes for REST v3).

| Scope | Why |
|---|---|
| `offline_access` | Refresh tokens (access tokens live 1 h). Without it the connection dies after an hour. |
| `read:jira-work` | Read issues, projects, comments, worklogs, attachments, links, fields, statuses, search, permissions. |
| `write:jira-work` | Create/edit/delete issues, comments, worklogs, attachments, links, transitions, watchers. |
| `read:jira-user` | `myself`, user search/lookup, groups picker/bulk, assignable users. |
| `manage:jira-project` | Create/update/delete **versions and components** (Atlassian accepts only this scope for those writes). |
| `manage:jira-configuration` | **Broad admin scope** (Atlassian's only accepted scope for `GET /group/member` and `GET /permissions`). It authorizes configuration changes *if the user is a Jira admin*; this app never calls a configuration-writing endpoint. **If your security policy rejects it, delete this one line from the manifest** — `get-group-members` and `list-permission-keys` then fail with a scope error (everything else is unaffected). |
| `read:board-scope:jira-software` | List/get boards, board configuration, board and backlog issue lists. |
| `write:board-scope:jira-software` | Move issues to the backlog. |
| `read:sprint:jira-software` | List/get sprints, sprint issue list. |
| `write:sprint:jira-software` | Create/update/start/close sprints, move issues into a sprint. |
| `delete:sprint:jira-software` | `delete-sprint`. |
| `read:issue-details:jira`, `read:jql:jira`, `read:project:jira` | Required alongside the board/sprint scopes by the Software endpoints (issue payloads, JQL filter, board projects). |

`read:me` is requested for the account email. Not requested on purpose: `delete:*` classic variants, `manage:jira-webhook`, `manage:jira-data-provider`.

## Tool design rules (read before changing tools)

- **Confirmation.** Every non-read tool is `alwaysAsk` (create/update/transition/comment/…); deletes and `close-sprint`
  additionally carry `irreversible` + `destructiveHint` and say **IRREVERSIBLE** in the description. 55 read tools, 22 writes, 9 irreversible.
- **Body format policy (ONE, everywhere): plain string OR ADF object.** Rich text in v3 is ADF. Every tool that writes
  `description`, `environment`, comment bodies, worklog comments or link comments accepts a plain string (converted to
  an ADF document: blank-line separated paragraphs, single newline = hard break, **no Markdown**) or a ready ADF
  document `{type:"doc",version:1,content:[…]}` sent verbatim (mentions, lists, code blocks). Anything else is rejected before
  the request. Applies to `create-issue`, `update-issue`, `bulk-create-issues`, `do-transition`, `add/update-comment`,
  `add/update-worklog`, `link-issues`. Custom multi-line text fields are *not* auto-converted (their schema is only known
  at runtime — read it with `get-edit-meta`); pass an ADF object. Reads return ADF untouched.
- **No invented `customfield_*`.** `get-create-meta-issue-types` → `get-create-meta-fields` (create) and `get-edit-meta` (edit)
  return the real field ids/schemas/allowed values; `list-fields` maps names to ids. (v3 replacement of the deprecated `GET /issue/createmeta`.)
- **`fields` replaces, `update` appends/removes** — stated in `update-issue`'s description.
- **Transitions:** `do-transition` takes only a numeric `transitionId` from `get-transitions`; a status name is rejected locally.
- **Field-level errors** (`errors`) always come back verbatim; bulk create returns partial results plus a `warning`.
- **Search:** `POST /search/jql` (the old `/search` is removed). Token pagination (`nextPageToken`/`isLast`), no total is invented
  (`count-issues` = Jira's *approximate* count), never auto-loops. JQL syntax errors are Jira's text verbatim; the description
  carries valid examples; `validate-jql` checks a query without running it. The new endpoint returns **ids only** unless `fields` is passed.
- **Users:** accountId only. Email lookups are hidden by Atlassian privacy (GDPR) by default: `search-users` with an email-like query
  and an empty result **fails explicitly** instead of claiming "no such user".
- **Agile is a different namespace** (`/rest/agile/1.0`) on the same gateway host; board/sprint/backlog **issue lists** use
  `/rest/software/1.0/…` because the spec marks the `/rest/agile/1.0` issue lists *deprecated* (token pagination). Every Agile description says so.
- **Watchers:** `add-watcher` sends a bare JSON string body, `remove-watcher` uses the `accountId` query param.
- **Delete-issue** requires `deleteSubtasks` explicitly and handles `204` with no body.
- **Attachments:** upload = base64 → multipart with `X-Atlassian-Token: no-check`; download of content is not offered (redirect to a signed URL).

## What is NOT verified (live-untested boundary)

Not verified against a live Atlassian site. Verified: URLs/methods/query parameters against the OpenAPI specs (scripted, 81 endpoints),
request/response handling against mocked `fetch` (167 tests). **Not** verified against a real site:
- the OAuth round-trip (authorize → code exchange with form-encoded body → refresh rotation) — Atlassian's docs show JSON bodies; the
  platform sends `application/x-www-form-urlencoded`, which RFC 6749 servers must accept but was not exercised;
- that the gateway routes `/rest/software/1.0/*` (taken from the spec; it is the documented successor of the agile lists);
- the exact 403/401 shape for a missing scope (the scope-naming heuristic reads `WWW-Authenticate` and the body);
- `Retry-After` presence on every 429, real pagination tokens, real ADF round-trips, Atlassian rate-limit behaviour, multi-site accounts;
- granular vs classic scope acceptance for the Agile endpoints on a given site (the spec lists the granular ones).

## Ops notes

- Catalog: the app appears in `list-catalog` after `pnpm sync` (reads `mcas/mca.atlassian.jira/manifest.json`).
- `tools.json` and `i18n/en.json` are **generated** (`bun scripts/generate-mca-tools.ts mca.atlassian.jira`; `scripts/generate-mca-i18n.ts` regenerates *all* MCAs). Never edit by hand; `test/unit/registry-sync.test.ts` fails on drift.
- Run tests: `cd mcas/mca.atlassian.jira && bun test`.
- Reconnect required after changing `scopes`.

## Tests

`bun test` in `mcas/mca.atlassian.jira`: `registry-sync` (tools.json ↔ code, annotation policy), `manifest` (shared Zod schema + OAuth block),
`jira` (site selection, error mapping, ADF policy, one contract per family, health check).

## Tool inventory

| Tool | Family | Access | Confirmation |
|---|---|---|---|
| `-health-check` | Internal | read | — |
| `create-issue` | Issues | write | alwaysAsk |
| `get-issue` | Issues | read | — |
| `update-issue` | Issues | write | alwaysAsk |
| `delete-issue` | Issues | **irreversible** | alwaysAsk |
| `bulk-create-issues` | Issues | write | alwaysAsk |
| `bulk-fetch-issues` | Issues | read | — |
| `assign-issue` | Issues | write | alwaysAsk |
| `get-transitions` | Issues | read | — |
| `do-transition` | Issues | write | alwaysAsk |
| `get-edit-meta` | Issues | read | — |
| `get-create-meta-issue-types` | Issues | read | — |
| `get-create-meta-fields` | Issues | read | — |
| `get-issue-changelog` | Issues | read | — |
| `list-watchers` | Issues | read | — |
| `add-watcher` | Issues | write | alwaysAsk |
| `remove-watcher` | Issues | write | alwaysAsk |
| `list-worklogs` | Issues | read | — |
| `add-worklog` | Issues | write | alwaysAsk |
| `update-worklog` | Issues | write | alwaysAsk |
| `delete-worklog` | Issues | **irreversible** | alwaysAsk |
| `search-issues` | Search | read | — |
| `count-issues` | Search | read | — |
| `validate-jql` | Search | read | — |
| `list-projects` | Projects | read | — |
| `get-project` | Projects | read | — |
| `get-project-issue-types` | Projects | read | — |
| `get-project-statuses` | Projects | read | — |
| `list-project-roles` | Projects | read | — |
| `get-project-role` | Projects | read | — |
| `list-project-versions` | Projects | read | — |
| `get-version` | Projects | read | — |
| `create-version` | Projects | write | alwaysAsk |
| `update-version` | Projects | write | alwaysAsk |
| `delete-version` | Projects | **irreversible** | alwaysAsk |
| `list-project-components` | Projects | read | — |
| `get-component` | Projects | read | — |
| `create-component` | Projects | write | alwaysAsk |
| `update-component` | Projects | write | alwaysAsk |
| `delete-component` | Projects | **irreversible** | alwaysAsk |
| `get-myself` | Users & groups | read | — |
| `get-user` | Users & groups | read | — |
| `search-users` | Users & groups | read | — |
| `bulk-get-users` | Users & groups | read | — |
| `find-assignable-users` | Users & groups | read | — |
| `find-groups` | Users & groups | read | — |
| `bulk-get-groups` | Users & groups | read | — |
| `get-group-members` | Users & groups | read | — |
| `list-boards` | Agile | read | — |
| `get-board` | Agile | read | — |
| `get-board-configuration` | Agile | read | — |
| `list-sprints` | Agile | read | — |
| `get-sprint` | Agile | read | — |
| `create-sprint` | Agile | write | alwaysAsk |
| `update-sprint` | Agile | write | alwaysAsk |
| `start-sprint` | Agile | write | alwaysAsk |
| `close-sprint` | Agile | **irreversible** | alwaysAsk |
| `delete-sprint` | Agile | **irreversible** | alwaysAsk |
| `get-sprint-issues` | Agile | read | — |
| `get-board-issues` | Agile | read | — |
| `get-backlog-issues` | Agile | read | — |
| `move-issues-to-sprint` | Agile | write | alwaysAsk |
| `move-issues-to-backlog` | Agile | write | alwaysAsk |
| `list-comments` | Reference data | read | — |
| `get-comment` | Reference data | read | — |
| `add-comment` | Reference data | write | alwaysAsk |
| `update-comment` | Reference data | write | alwaysAsk |
| `delete-comment` | Reference data | **irreversible** | alwaysAsk |
| `list-attachments` | Reference data | read | — |
| `get-attachment` | Reference data | read | — |
| `get-attachment-settings` | Reference data | read | — |
| `add-attachment` | Reference data | write | alwaysAsk |
| `delete-attachment` | Reference data | **irreversible** | alwaysAsk |
| `list-issue-link-types` | Reference data | read | — |
| `list-issue-links` | Reference data | read | — |
| `link-issues` | Reference data | write | alwaysAsk |
| `get-issue-link` | Reference data | read | — |
| `delete-issue-link` | Reference data | **irreversible** | alwaysAsk |
| `list-priorities` | Reference data | read | — |
| `list-statuses` | Reference data | read | — |
| `list-resolutions` | Reference data | read | — |
| `list-fields` | Reference data | read | — |
| `get-my-permissions` | Permissions | read | — |
| `list-permission-keys` | Permissions | read | — |
| `check-permissions` | Permissions | read | — |
| `get-permitted-projects` | Permissions | read | — |

## Coverage vs the official specs

Counts: REST v3 spec = 630 operations, Agile/Software spec = 105 → **81 distinct endpoints implemented (85 tools; a few tools share
an endpoint, e.g. `get-issue`/`list-attachments`/`list-issue-links`)**, 654 omitted and declared below. "Tested" means a contract test with
mocked `fetch`; nothing is live-tested.

### Implemented endpoints → tools

| Namespace | Endpoint | Tool(s) | OAuth scope(s) per spec | Confirmation | Status |
|---|---|---|---|---|---|
| REST v3 | `GET /rest/api/3/attachment/meta` | `get-attachment-settings` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/attachment/{id}` | `delete-attachment` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/attachment/{id}` | `get-attachment` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/component` | `create-component` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/component/{id}` | `delete-component` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/component/{id}` | `get-component` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/component/{id}` | `update-component` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/field` | `list-fields` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/group/bulk` | `bulk-get-groups` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/group/member` | `get-group-members` | manage:jira-configuration | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/groups/picker` | `find-groups` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue` | `create-issue` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/bulk` | `bulk-create-issues` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/bulkfetch` | `bulk-fetch-issues` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes` | `get-create-meta-issue-types` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes/{issueTypeId}` | `get-create-meta-fields` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/issue/{issueIdOrKey}` | `delete-issue` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}` | `get-issue`, `list-attachments`, `list-issue-links` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/issue/{issueIdOrKey}` | `update-issue` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/issue/{issueIdOrKey}/assignee` | `assign-issue` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/{issueIdOrKey}/attachments` | `add-attachment` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/changelog` | `get-issue-changelog` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/comment` | `list-comments` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/{issueIdOrKey}/comment` | `add-comment` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/issue/{issueIdOrKey}/comment/{id}` | `delete-comment` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/comment/{id}` | `get-comment` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/issue/{issueIdOrKey}/comment/{id}` | `update-comment` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/editmeta` | `get-edit-meta` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/transitions` | `get-transitions` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/issue/{issueIdOrKey}/watchers` | `remove-watcher` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/watchers` | `list-watchers` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/{issueIdOrKey}/watchers` | `add-watcher` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issue/{issueIdOrKey}/worklog` | `list-worklogs` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issue/{issueIdOrKey}/worklog` | `add-worklog` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/issue/{issueIdOrKey}/worklog/{id}` | `delete-worklog` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/issue/{issueIdOrKey}/worklog/{id}` | `update-worklog` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/issueLink` | `link-issues` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `DELETE /rest/api/3/issueLink/{linkId}` | `delete-issue-link` | write:jira-work | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issueLink/{linkId}` | `get-issue-link` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issueLinkType` | `list-issue-link-types` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/issuetype/project` | `get-project-issue-types` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/jql/parse` | `validate-jql` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/mypermissions` | `get-my-permissions` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/myself` | `get-myself` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/permissions` | `list-permission-keys` | manage:jira-configuration | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/permissions/check` | `check-permissions` | — | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/permissions/project` | `get-permitted-projects` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/priority` (spec marks deprecated) | `list-priorities` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/search` | `list-projects` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}` | `get-project` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}/component` | `list-project-components` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}/role` | `list-project-roles` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}/role/{id}` | `get-project-role` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}/statuses` | `get-project-statuses` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/project/{projectIdOrKey}/version` | `list-project-versions` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/resolution/search` | `list-resolutions` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/search/approximate-count` | `count-issues` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/search/jql` | `search-issues` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/status` | `list-statuses` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/user` | `get-user` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/user/assignable/search` | `find-assignable-users` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/user/bulk` | `bulk-get-users` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/user/search` | `search-users` | read:jira-user | read-only | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/version` | `create-version` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `GET /rest/api/3/version/{id}` | `get-version` | read:jira-work | read-only | implemented + tested (mocked) |
| REST v3 | `PUT /rest/api/3/version/{id}` | `update-version` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| REST v3 | `POST /rest/api/3/version/{id}/removeAndSwap` | `delete-version` | manage:jira-project | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `POST /rest/agile/1.0/backlog/issue` | `move-issues-to-backlog` | write:board-scope:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `POST /rest/agile/1.0/backlog/{boardId}/issue` | `move-issues-to-backlog` | write:board-scope:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `GET /rest/agile/1.0/board` | `list-boards` | read:board-scope:jira-software, read:project:jira | read-only | implemented + tested (mocked) |
| Agile / Software | `GET /rest/agile/1.0/board/{boardId}` | `get-board` | read:board-scope:jira-software, read:issue-details:jira | read-only | implemented + tested (mocked) |
| Agile / Software | `GET /rest/agile/1.0/board/{boardId}/configuration` | `get-board-configuration` | read:board-scope.admin:jira-software, read:project:jira | read-only | implemented + tested (mocked) |
| Agile / Software | `GET /rest/agile/1.0/board/{boardId}/sprint` | `list-sprints` | read:sprint:jira-software | read-only | implemented + tested (mocked) |
| Agile / Software | `POST /rest/agile/1.0/sprint` | `create-sprint` | write:sprint:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `DELETE /rest/agile/1.0/sprint/{sprintId}` | `delete-sprint` | delete:sprint:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `GET /rest/agile/1.0/sprint/{sprintId}` | `get-sprint` | read:sprint:jira-software | read-only | implemented + tested (mocked) |
| Agile / Software | `POST /rest/agile/1.0/sprint/{sprintId}` | `close-sprint`, `start-sprint`, `update-sprint` | write:sprint:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `POST /rest/agile/1.0/sprint/{sprintId}/issue` | `move-issues-to-sprint` | write:sprint:jira-software | alwaysAsk | implemented + tested (mocked) |
| Agile / Software | `GET /rest/software/1.0/board/{boardId}/backlog` | `get-backlog-issues` | read:board-scope:jira-software, read:issue-details:jira | read-only | implemented + tested (mocked) |
| Agile / Software | `GET /rest/software/1.0/board/{boardId}/issue` | `get-board-issues` | read:board-scope:jira-software, read:issue-details:jira | read-only | implemented + tested (mocked) |
| Agile / Software | `GET /rest/software/1.0/sprint/{sprintId}/issue` | `get-sprint-issues` | read:sprint:jira-software, read:issue-details:jira, read:jql:jira | read-only | implemented + tested (mocked) |

### Omitted endpoints (by spec tag)

Every operation of the two specs that is not in the table above is omitted. Grouped by spec tag (`ops` = operations in that tag that are NOT implemented):

| Namespace | Spec tag | ops omitted | Reason |
|---|---|---:|---|
| REST v3 | (untagged) | 1 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Agents | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Announcement banner | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | App data policies | 2 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | App migration | 3 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | App properties | 8 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Application roles | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Audit records | 1 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Avatars | 7 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Classification levels | 1 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Dashboards | 17 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Dynamic modules | 3 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Field schemes | 15 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Filter sharing | 6 | Saved filters: not in the requested surface (JQL search covers the need); candidate for a later version |
| REST v3 | Filters | 13 | Saved filters: not in the requested surface (JQL search covers the need); candidate for a later version |
| REST v3 | Group and user picker | 1 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Groups | 5 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue attachments | 4 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue bulk operations | 9 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue comment properties | 4 | Entity-property (key/value) storage: niche, extension-oriented; not in the requested surface |
| REST v3 | Issue comments | 1 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue custom field associations | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue custom field configuration (apps) | 3 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Issue custom field contexts | 15 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue custom field options | 7 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue custom field options (apps) | 8 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Issue custom field values (apps) | 2 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Issue field configurations | 15 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue fields | 10 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue link types | 4 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue navigator settings | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue notification schemes | 8 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue panels | 2 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Issue priorities | 7 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue properties | 8 | Entity-property (key/value) storage: niche, extension-oriented; not in the requested surface |
| REST v3 | Issue redaction | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue remote links | 6 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue resolutions | 7 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue search | 5 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue security level | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue security schemes | 16 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue type properties | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue type schemes | 10 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue type screen schemes | 11 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Issue types | 7 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue votes | 3 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue watchers | 1 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issue worklog properties | 4 | Entity-property (key/value) storage: niche, extension-oriented; not in the requested surface |
| REST v3 | Issue worklogs | 6 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Issues | 12 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | JQL | 6 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | JQL functions (apps) | 3 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Jira expressions | 3 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Jira settings | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Labels | 1 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | License metrics | 3 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Migration of Connect modules to Forge | 2 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Myself | 5 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Permission schemes | 9 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Plans | 7 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Policies | 7 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Priority schemes | 8 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project avatars | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project categories | 5 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project classification levels | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project components | 3 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Project email | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project features | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project key and name validation | 3 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project permission schemes | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project properties | 4 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Project role actors | 6 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project roles | 7 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Project templates | 5 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project types | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Project versions | 10 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Projects | 10 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Screen schemes | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Screen tab fields | 4 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Screen tabs | 6 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Screens | 7 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Server info | 1 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Service Registry | 1 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Status | 9 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Tasks | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Teams in plan | 9 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Time tracking | 5 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | UI modifications (apps) | 4 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | User properties | 4 | Entity-property (key/value) storage: niche, extension-oriented; not in the requested surface |
| REST v3 | User search | 6 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Users | 11 | Not in the requested surface (declared gap; candidate for a later version) |
| REST v3 | Webhooks | 5 | Connect/Forge app-only or app-lifecycle API (not callable as a user-facing OAuth 3LO integration, or no value for an agent) |
| REST v3 | Workflow scheme drafts | 14 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflow scheme project associations | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflow schemes | 19 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflow status categories | 2 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflow statuses | 1 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflow transition rules | 3 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| REST v3 | Workflows | 17 | Jira administration / configuration surface (schemes, workflows, screens, settings…): needs admin scopes, high blast radius, outside the requested surface |
| Agile / Software | Board | 27 | Board administration (create/delete/features/quick filters/reports/properties) or deprecated agile issue list replaced by /rest/software/1.0 — not in the requested surface |
| Agile / Software | Builds | 4 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Deployments | 5 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | DevOps Components | 4 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Development Information | 6 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Epic | 9 | Agile epic/rank/estimation: not in the requested surface (epic membership is the `parent` field via REST v3); candidate for a later version |
| Agile / Software | Feature Flags | 4 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Issue | 4 | Agile epic/rank/estimation: not in the requested surface (epic membership is the `parent` field via REST v3); candidate for a later version |
| Agile / Software | Operations | 9 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Remote Links | 4 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Security Information | 8 | DevOps provider API for build/deployment/feature-flag vendor apps (Forge/Connect providers), not a user workflow |
| Agile / Software | Sprint | 7 | Deprecated agile issue list (replaced by /rest/software/1.0, implemented), sprint properties/swap or approximate counts — not in the requested surface |
