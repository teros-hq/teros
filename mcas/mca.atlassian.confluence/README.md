# Confluence (`mca.atlassian.confluence`)

Teros app for **Confluence Cloud**: spaces, pages (create / update / delete / children / ancestors / versions),
blogposts, footer and inline comments, labels, attachments (incl. upload), **CQL search** and users — through the
Atlassian **OAuth 2.0 (3LO)** gateway. 48 tools + a health check; every tool is contract-tested against a mocked
`fetch` (no live Atlassian account was available — see [What is NOT verified](#what-is-not-verified-live-untested-boundary)).

Source of truth: the official OpenAPI specs
([REST v2](https://dac-static.atlassian.com/cloud/confluence/openapi-v2.v3.json),
[REST v1](https://dac-static.atlassian.com/cloud/confluence/swagger.v3.json)). URLs, query parameters, methods and
required scopes of every tool were checked against them.

## Shared Atlassian layer (reused from `mca.atlassian.jira`, not re-invented)

`mcas/mca.atlassian.jira/README.md` ("Atlassian shared layer") is the contract. This app copies it and changes only what is
product-specific:

| Concern | Same as Jira | Confluence-specific |
|---|---|---|
| Manifest auth block | `oauth2`, `provider: "atlassian"`, `CLIENT_ID`/`CLIENT_SECRET`, `ACCESS_TOKEN`/`REFRESH_TOKEN`, `pkce:false`, `offline_access` | Confluence scopes (below); extra field `CONFLUENCE_SITE` instead of `JIRA_SITE` |
| cloudId | `GET /oauth/token/accessible-resources`, cached 5 min per token hash | sites kept only if they carry a *confluence* scope (the endpoint lists Jira sites too) |
| Site choice | explicit `site` arg → pinned field → the only site → error listing sites; never a guess | — |
| Gateway URL | `https://api.atlassian.com/ex/<product>/{cloudId}/…`, never the site domain | `ex/confluence`; **two API generations** on the same host: `/wiki/api/v2` and `/wiki/rest/api` (v1) |
| 401 / 403 / 429 | actionable re-auth; names the missing scope; `Retry-After` surfaced, no retry | + **409** explained (stale version / duplicate title); Confluence error bodies (`errors[]`, `message`, `data.errors[]`) kept verbatim |
| OAuth provider | Uses the built-in `atlassian` OAuth provider (`packages/backend/src/auth/mca-oauth.ts`, audience `api.atlassian.com`). | — |

Confluence is `oauth2` only. The client file
(`src/lib/confluence-client.ts`) is the Jira client with `jira→confluence`, the family map `{v2, v1}`, the Confluence
error parser and `nextCursor` extraction; `src/lib/args.ts` is identical plus numeric-id helpers.

## v2 first, v1 only where v2 cannot (every use is named in the tool description)

Confluence has two live REST APIs. v2 is used for everything it covers. These capabilities **do not exist in v2** (verified in the v2 spec), so the tool uses v1 and its description says "**v1**":

| Tool | v1 endpoint | Why v1 |
|---|---|---|
| `search-content` | `GET /wiki/rest/api/search?cql=` | v2 has **no search endpoint at all** (CQL exists only in v1) |
| `add-labels` | `POST /wiki/rest/api/content/{id}/label` | v2 can only *read* labels |
| `remove-label` | `DELETE /wiki/rest/api/content/{id}/label?name=` | same; query-param variant so names with `/` work |
| `upload-attachment` | `POST` / `PUT /wiki/rest/api/content/{id}/child/attachment` | v2 has **no upload** (only list/get/delete) |
| `get-current-user` | `GET /wiki/rest/api/user/current` | v2 has no "me" endpoint |
| `get-user` | `GET /wiki/rest/api/user?accountId=` | v2 only offers bulk lookup (`get-users-bulk`, used for that) |
| `search-users` | `GET /wiki/rest/api/search/user?cql=user.fullname~"…"` | v2 has no user search; `/search` no longer accepts user CQL fields |
| health check | `GET /wiki/rest/api/user/current` | cheapest authenticated probe |

Comments are **fully v2** (footer *and* inline: list, get, replies, create, update, delete) — no v1 needed. Space-by-key is v2 too
(`GET /spaces?keys=KEY`; there is no get-by-key endpoint, the filter is the documented way).

## Decisions

### Body format: explicit, no Markdown conversion

Confluence does not speak Markdown. Writes accept `storage` (XHTML), `atlas_doc_format` (ADF JSON) and legacy `wiki`.
A Markdown→storage converter would silently mangle tables, macros and code blocks of a corporate wiki, so **there is none**.
Every body-writing tool (`create/update-page`, `create/update-blogpost`, `create/update-*-comment`) takes `body` + `bodyFormat`:

| `bodyFormat` | `body` | Notes |
|---|---|---|
| `storage` (default) | storage-format XHTML string, e.g. `<h2>Intro</h2><p>Text</p>` | a string **without any tag** is rejected before the request, with the fix spelled out (never stored as a literal `# Markdown` blob) |
| `atlas_doc_format` | ADF object `{type:"doc",version:1,content:[…]}` or its JSON string | validated, sent as a JSON string (what the API expects) |
| `plain` | plain text | HTML-escaped; blank line = `<p>`, newline = `<br/>`; `**x**` stays literal |

`wiki` markup is **not offered** (agents confuse it with Markdown). Reads return what Confluence sends: ask `bodyFormat` on the get/list
tools or **no body is returned** (Confluence default; stated in every description).

### Updates: the version-bump footgun

Confluence rejects every update (PUT) unless `version.number` = *current + 1*. `update-page`, `update-blogpost`,
`update-footer-comment` and `update-inline-comment`:

1. `GET` the live object → read `version.number` (if it cannot be read: error, **no guess**);
2. send `current + 1` (+ optional `versionMessage`), return the API response plus `versionBump:{from,to}`;
3. optional `expectedVersion` = optimistic lock: if the live version differs, **nothing is written** and the error says so;
4. a 409 from Confluence (race between our read and write) surfaces verbatim with an explanation — never auto-retried.

Further semantics: `update-page` with only `title` uses `PUT /pages/{id}/title` (the body is not touched); with `body` the title defaults to the
current one (the API requires it). `update-blogpost` requires `body` (no title-only endpoint exists). `update-inline-comment` with only `resolved`
re-sends the current storage body because the API requires one. Trashed/archived pages cannot be updated (explicit error).
**Every update tool is `destructiveHint` + `alwaysAsk` and says OVERWRITES** — the body replaces the whole previous body; there is no patch.

### Deletes

`delete-page`, `delete-blogpost`, `delete-attachment`: default = **trash** (recoverable). `purge: true` = permanent, and Confluence only allows it on
content that is *already* trashed. `draft: true` discards an unpublished draft (permanent). `delete-*-comment`: comments have no trash — permanent.
All `delete-*` are `irreversible` + `destructiveHint` + `alwaysAsk` and say IRREVERSIBLE.

### CQL (search-content)

Agents guess CQL wrong (they write SQL or JQL). The tool description carries valid examples, the field list, operators and the classic pitfalls
(`space` takes the **key**, user fields take accountIds, `~` vs `=`). On a 400 the original Confluence message (`Error parsing cql…`, `Could not parse cql : …`) is returned
**verbatim** followed by the offending query and the same examples; the error is never swallowed or rewritten. Pagination: `nextCursor` (from `_links.next`) → `cursor`.
The v1 search index lags writes by a few seconds, and results respect the caller's permissions.

### Pagination

v2 is cursor-based. Responses are returned untouched plus a convenience `nextCursor` lifted from `_links.next` (absent = last page). Tools never loop by themselves.

### Multi-site

Same rule as Jira (`site` argument per call, optional pin `CONFLUENCE_SITE`, auto when exactly one site, otherwise an error that lists the sites).

## Create the Atlassian OAuth app (installer)

1. <https://developer.atlassian.com/console/myapps/> → **Create → OAuth 2.0 integration** (one app may carry both Jira and Confluence; then reuse the same `CLIENT_ID`/`CLIENT_SECRET` system secrets).
2. **Authorization → OAuth 2.0 (3LO)**: callback URL `{TEROS_BACKEND_URL}/auth/mca/callback` (exact match, scheme included).
3. **Permissions**: add **Confluence API** and enable the scopes below. Mixing granular (v2) and classic (v1) scopes in one app is allowed.
4. Copy Client ID / Secret into the Teros system secrets of `mca.atlassian.confluence`. Connect in Teros and approve the site(s); optionally set `CONFLUENCE_SITE`.

## Scopes (and why)

| Scope | Used by |
|---|---|
| `offline_access` | refresh tokens (access tokens live 1 h) |
| `read:space:confluence` | list/get spaces, space-by-key |
| `read:page:confluence` | pages, blogposts, versions, children, labels (read), space pages/blogposts |
| `write:page:confluence` | create/update pages and blogposts |
| `delete:page:confluence` | delete pages and blogposts |
| `read:hierarchical-content:confluence` | `list-page-descendants` |
| `read:content.metadata:confluence` | `list-page-ancestors` |
| `read:comment:confluence` / `write:comment:confluence` / `delete:comment:confluence` | comments (footer + inline) |
| `read:attachment:confluence` / `delete:attachment:confluence` | list/get/delete attachments |
| `read:user:confluence` | `get-users-bulk` (v2) |
| `search:confluence` | `search-content` (v1) |
| `read:content-details:confluence` | `search-users` (v1 `/search/user`) |
| `read:confluence-user` | `get-current-user`, `get-user`, health check (v1) |
| `read:me` | account email shown for the connection |
| `write:confluence-content` | `add-labels`, `remove-label` (v1) |
| `write:confluence-file` | `upload-attachment` (v1) |

Not requested on purpose: any admin/configuration scope (`manage:*`, space-permission scopes), `write:space`, whiteboard/database/folder/embed/custom-content scopes.
A scope missing at call time yields a 403 whose message names it (when Atlassian does) — add it in the console, then reconnect.

## Tool design rules

- **Confirmation.** Every non-read tool is `alwaysAsk`. Updates are `OVERWRITE` (destructive hint + "OVERWRITES"); deletes are `irreversible`.
  Counts: 32 read tools, 16 writes (4 overwriting updates, 5 deletes — page, blogpost, attachment, footer comment, inline comment — 2 creates for content + 2 for comments, 2 label writes, 1 upload).
- **Numeric ids only.** v2 addresses pages/blogposts/spaces/comments by numeric id; ids are validated as digits before any request (no titles, keys or path tricks). Attachment ids are strings (`att123`).
- **Space by key.** `create-page` / `create-blogpost` accept `spaceId` or `spaceKey` (resolved via `GET /spaces?keys=`, exact match, unknown key = error, never a guess).
- **No swallowing, no fallbacks.** No retries, no silent v2→v1 fallback, network errors propagate; the only `catch` (search) rethrows with the original message plus CQL help.
- **tools.json and i18n/en.json are GENERATED** (`bun scripts/generate-mca-tools.ts mca.atlassian.confluence`, then `bun scripts/generate-mca-i18n.ts` — note that the i18n script rewrites every MCA). A registry-sync test pins tools.json ↔ source.

## What is NOT verified (live-untested boundary)

Not verified against a live Atlassian site: **nothing was run against api.atlassian.com**. Verified: URL, method, query, body and headers of every tool against the official specs and
mocked `fetch`; error mapping; version-bump logic; body policy; manifest against the platform's Zod schema. NOT verified live:

- the OAuth round-trip (needs a real OAuth app);
- that granular v2 scopes + classic v1 scopes together authorise every call (per spec yes; Atlassian is known to differ occasionally from its docs);
- real Confluence error bodies (the parser handles the documented v1/v2 shapes; unexpected shapes are kept raw);
- multipart upload acceptance (`X-Atlassian-Token: nocheck`, field `file`, optional `comment`/`minorEdit`) and the size limit;
- `title`-only update via `PUT /pages/{id}/title` and the inline-comment selection semantics (`textSelectionMatchCount/Index`);
- v1 search `nextCursor` behaviour on large result sets and index lag.

## Declared gaps (deliberate omissions)

Space creation, permissions/restrictions/roles, redaction, classification, user invites, custom content, whiteboards, databases, smart links, folders, tasks, content properties, likes,
attachment download, page move, Markdown conversion, `wiki` markup — each row is justified in the coverage table below. Attachment **download** is not offered: bytes are not streamed through tools (metadata + `downloadLink` only).

## Coverage

### Tool → endpoint

| Tool | API | Endpoint |
|---|---|---|
| `list-spaces` / `get-space` / `get-space-by-key` | v2 | `GET /spaces`, `GET /spaces/{id}`, `GET /spaces?keys=` |
| `list-space-pages` / `list-space-blogposts` | v2 | `GET /spaces/{id}/pages`, `GET /spaces/{id}/blogposts` |
| `list-pages` / `get-page` / `create-page` / `update-page` / `delete-page` | v2 | `GET/POST /pages`, `GET/PUT/DELETE /pages/{id}`, `PUT /pages/{id}/title` |
| `list-page-children` / `list-page-descendants` / `list-page-ancestors` / `list-page-versions` | v2 | `GET /pages/{id}/children|descendants|ancestors|versions` |
| `list-blogposts` / `get-blogpost` / `create-blogpost` / `update-blogpost` / `delete-blogpost` | v2 | `GET/POST /blogposts`, `GET/PUT/DELETE /blogposts/{id}` |
| `list-{page,blogpost}-{footer,inline}-comments`, `get-{footer,inline}-comment`, `list-{footer,inline}-comment-replies`, `create/update/delete-{footer,inline}-comment` | v2 | `/pages|blogposts/{id}/footer-comments|inline-comments`, `/footer-comments*`, `/inline-comments*` |
| `list-page-labels` / `list-blogpost-labels` | v2 | `GET /pages|blogposts/{id}/labels` |
| `add-labels` / `remove-label` | **v1** | `POST /content/{id}/label`, `DELETE /content/{id}/label?name=` |
| `list-attachments` / `list-page-attachments` / `list-blogpost-attachments` / `get-attachment` / `delete-attachment` | v2 | `GET /attachments`, `GET /pages|blogposts/{id}/attachments`, `GET/DELETE /attachments/{id}` |
| `upload-attachment` | **v1** | `POST|PUT /content/{id}/child/attachment` |
| `search-content` | **v1** | `GET /search?cql=` |
| `get-current-user` / `get-user` / `search-users` | **v1** | `GET /user/current`, `GET /user?accountId=`, `GET /search/user?cql=` |
| `get-users-bulk` | v2 | `POST /users-bulk` |

### Confluence REST v2 — every operation (252)

"implemented + tested" = a contract test asserts URL, method, query and body. There is **no "implemented-untested"** row: nothing was implemented without a test.
Live-untested applies to *all* rows (see above).

| HTTP | v2 path | operationId | Status | Tool / reason |
|---|---|---|---|---|
| GET | `/pages/{id}/restriction-state` | getPageRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/pages/{id}/restriction-state` | setPageRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/blogposts/{id}/restriction-state` | getBlogPostRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/blogposts/{id}/restriction-state` | setBlogPostRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/databases/{id}/restriction-state` | getDatabaseRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/databases/{id}/restriction-state` | setDatabaseRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/whiteboards/{id}/restriction-state` | getWhiteboardRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/whiteboards/{id}/restriction-state` | setWhiteboardRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/folders/{id}/restriction-state` | getFolderRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/folders/{id}/restriction-state` | setFolderRestrictionState | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/pages/{id}/permissions` | getPagePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/pages/{id}/permissions` | addPagePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/pages/{id}/permissions` | setPagePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/pages/{id}/permissions` | deletePagePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/blogposts/{id}/permissions` | getBlogPostPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/blogposts/{id}/permissions` | addBlogPostPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/blogposts/{id}/permissions` | setBlogPostPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/blogposts/{id}/permissions` | deleteBlogPostPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/databases/{id}/permissions` | getDatabasePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/databases/{id}/permissions` | addDatabasePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/databases/{id}/permissions` | setDatabasePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/databases/{id}/permissions` | deleteDatabasePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/whiteboards/{id}/permissions` | getWhiteboardPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/whiteboards/{id}/permissions` | addWhiteboardPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/whiteboards/{id}/permissions` | setWhiteboardPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/whiteboards/{id}/permissions` | deleteWhiteboardPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/folders/{id}/permissions` | getFolderPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/folders/{id}/permissions` | addFolderPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/folders/{id}/permissions` | setFolderPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/folders/{id}/permissions` | deleteFolderPermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/admin-key` | getAdminKey | ⛔ omitted | Admin-key management is a privileged tenant operation; not exposed. |
| POST | `/admin-key` | enableAdminKey | ⛔ omitted | Admin-key management is a privileged tenant operation; not exposed. |
| DELETE | `/admin-key` | disableAdminKey | ⛔ omitted | Admin-key management is a privileged tenant operation; not exposed. |
| GET | `/attachments` | getAttachments | ✅ implemented + tested | list-attachments |
| GET | `/attachments/{id}` | getAttachmentById | ✅ implemented + tested | get-attachment |
| DELETE | `/attachments/{id}` | deleteAttachment | ✅ implemented + tested | delete-attachment |
| GET | `/attachments/{id}/labels` | getAttachmentLabels | ⛔ omitted | Space/attachment/custom-content label lists: not requested (page and blogpost labels are covered). |
| GET | `/attachments/{id}/operations` | getAttachmentOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/attachments/{attachment-id}/properties` | getAttachmentContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/attachments/{attachment-id}/properties` | createAttachmentProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/attachments/{attachment-id}/properties/{property-id}` | getAttachmentContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/attachments/{attachment-id}/properties/{property-id}` | updateAttachmentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/attachments/{attachment-id}/properties/{property-id}` | deleteAttachmentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/attachments/{id}/versions` | getAttachmentVersions | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/attachments/{attachment-id}/versions/{version-number}` | getAttachmentVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/attachments/{id}/footer-comments` | getAttachmentComments | ⛔ omitted | Attachment sub-resources (versions/labels/operations/comments): not requested; metadata and delete are covered. |
| GET | `/blogposts` | getBlogPosts | ✅ implemented + tested | list-blogposts |
| POST | `/blogposts` | createBlogPost | ✅ implemented + tested | create-blogpost |
| GET | `/blogposts/{id}` | getBlogPostById | ✅ implemented + tested | get-blogpost |
| PUT | `/blogposts/{id}` | updateBlogPost | ✅ implemented + tested | update-blogpost |
| DELETE | `/blogposts/{id}` | deleteBlogPost | ✅ implemented + tested | delete-blogpost |
| GET | `/blogposts/{id}/attachments` | getBlogpostAttachments | ✅ implemented + tested | list-blogpost-attachments |
| GET | `/blogposts/{id}/custom-content` | getCustomContentByTypeInBlogPost | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/blogposts/{id}/labels` | getBlogPostLabels | ✅ implemented + tested | list-blogpost-labels |
| GET | `/blogposts/{id}/likes/count` | getBlogPostLikeCount | ⛔ omitted | Likes: not requested. |
| GET | `/blogposts/{id}/likes/users` | getBlogPostLikeUsers | ⛔ omitted | Likes: not requested. |
| GET | `/blogposts/{blogpost-id}/properties` | getBlogpostContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/blogposts/{blogpost-id}/properties` | createBlogpostProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/blogposts/{blogpost-id}/properties/{property-id}` | getBlogpostContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/blogposts/{blogpost-id}/properties/{property-id}` | updateBlogpostPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/blogposts/{blogpost-id}/properties/{property-id}` | deleteBlogpostPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/blogposts/{id}/operations` | getBlogPostOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/blogposts/{id}/versions` | getBlogPostVersions | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/blogposts/{blogpost-id}/versions/{version-number}` | getBlogPostVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| POST | `/content/convert-ids-to-types` | convertContentIdsToContentTypes | ⛔ omitted | Id→type conversion helper: low value (get-page/get-blogpost fail clearly on a wrong type). |
| GET | `/custom-content` | getCustomContentByType | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| POST | `/custom-content` | createCustomContent | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/custom-content/{id}` | getCustomContentById | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| PUT | `/custom-content/{id}` | updateCustomContent | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| DELETE | `/custom-content/{id}` | deleteCustomContent | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/custom-content/{id}/attachments` | getCustomContentAttachments | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/custom-content/{id}/footer-comments` | getCustomContentComments | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/custom-content/{id}/labels` | getCustomContentLabels | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/custom-content/{id}/operations` | getCustomContentOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/custom-content/{custom-content-id}/properties` | getCustomContentContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/custom-content/{custom-content-id}/properties` | createCustomContentProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/custom-content/{custom-content-id}/properties/{property-id}` | getCustomContentContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/custom-content/{custom-content-id}/properties/{property-id}` | updateCustomContentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/custom-content/{custom-content-id}/properties/{property-id}` | deleteCustomContentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/labels` | getLabels | ⛔ omitted | Global label browsing: label-based lookup is covered by CQL (`label = "x"` in search-content). |
| GET | `/labels/{id}/attachments` | getLabelAttachments | ⛔ omitted | Global label browsing: label-based lookup is covered by CQL (`label = "x"` in search-content). |
| GET | `/labels/{id}/blogposts` | getLabelBlogPosts | ⛔ omitted | Global label browsing: label-based lookup is covered by CQL (`label = "x"` in search-content). |
| GET | `/labels/{id}/pages` | getLabelPages | ⛔ omitted | Global label browsing: label-based lookup is covered by CQL (`label = "x"` in search-content). |
| GET | `/pages` | getPages | ✅ implemented + tested | list-pages |
| POST | `/pages` | createPage | ✅ implemented + tested | create-page |
| GET | `/pages/{id}` | getPageById | ✅ implemented + tested | get-page (+ read inside update-page) |
| PUT | `/pages/{id}` | updatePage | ✅ implemented + tested | update-page |
| DELETE | `/pages/{id}` | deletePage | ✅ implemented + tested | delete-page |
| GET | `/pages/{id}/attachments` | getPageAttachments | ✅ implemented + tested | list-page-attachments |
| GET | `/pages/{id}/custom-content` | getCustomContentByTypeInPage | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/pages/{id}/labels` | getPageLabels | ✅ implemented + tested | list-page-labels |
| GET | `/pages/{id}/likes/count` | getPageLikeCount | ⛔ omitted | Likes: not requested. |
| GET | `/pages/{id}/likes/users` | getPageLikeUsers | ⛔ omitted | Likes: not requested. |
| GET | `/pages/{id}/operations` | getPageOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/pages/{page-id}/properties` | getPageContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/pages/{page-id}/properties` | createPageProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/pages/{page-id}/properties/{property-id}` | getPageContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/pages/{page-id}/properties/{property-id}` | updatePagePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/pages/{page-id}/properties/{property-id}` | deletePagePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/pages/{id}/redact` | postRedactPage | ⛔ omitted | Redaction irreversibly blanks content for compliance; deliberately not exposed to agents. |
| POST | `/blogposts/{id}/redact` | postRedactBlog | ⛔ omitted | Redaction irreversibly blanks content for compliance; deliberately not exposed to agents. |
| PUT | `/pages/{id}/title` | updatePageTitle | ✅ implemented + tested | update-page (title-only) |
| GET | `/pages/{id}/versions` | getPageVersions | ✅ implemented + tested | list-page-versions |
| POST | `/whiteboards` | createWhiteboard | ⛔ omitted | Whiteboards: separate content type, not requested. |
| GET | `/whiteboards/{id}` | getWhiteboardById | ⛔ omitted | Whiteboards: separate content type, not requested. |
| DELETE | `/whiteboards/{id}` | deleteWhiteboard | ⛔ omitted | Whiteboards: separate content type, not requested. |
| GET | `/whiteboards/{id}/properties` | getWhiteboardContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/whiteboards/{id}/properties` | createWhiteboardProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/whiteboards/{whiteboard-id}/properties/{property-id}` | getWhiteboardContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/whiteboards/{whiteboard-id}/properties/{property-id}` | updateWhiteboardPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/whiteboards/{whiteboard-id}/properties/{property-id}` | deleteWhiteboardPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/whiteboards/{id}/operations` | getWhiteboardOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/whiteboards/{id}/direct-children` | getWhiteboardDirectChildren | ⛔ omitted | Whiteboards: separate content type, not requested. |
| GET | `/whiteboards/{id}/descendants` | getWhiteboardDescendants | ⛔ omitted | Whiteboards: separate content type, not requested. |
| GET | `/whiteboards/{id}/ancestors` | getWhiteboardAncestors | ⛔ omitted | Whiteboards: separate content type, not requested. |
| POST | `/databases` | createDatabase | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}` | getDatabaseById | ⛔ omitted | Databases: separate content type, not requested. |
| DELETE | `/databases/{id}` | deleteDatabase | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/properties` | getDatabaseContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/databases/{id}/properties` | createDatabaseProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/databases/{database-id}/properties/{property-id}` | getDatabaseContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/databases/{database-id}/properties/{property-id}` | updateDatabasePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/databases/{database-id}/properties/{property-id}` | deleteDatabasePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/databases/{id}/operations` | getDatabaseOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/databases/{id}/direct-children` | getDatabaseDirectChildren | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/descendants` | getDatabaseDescendants | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/ancestors` | getDatabaseAncestors | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/fields` | getDatabaseFields | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/views` | getDatabaseViews | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/entries` | getDatabaseEntries | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/databases/{id}/entries/{entryId}` | getDatabaseEntryById | ⛔ omitted | Databases: separate content type, not requested. |
| POST | `/embeds` | createSmartLink | ⛔ omitted | Smart Links: separate content type, not requested. |
| GET | `/embeds/{id}` | getSmartLinkById | ⛔ omitted | Smart Links: separate content type, not requested. |
| DELETE | `/embeds/{id}` | deleteSmartLink | ⛔ omitted | Smart Links: separate content type, not requested. |
| GET | `/embeds/{id}/properties` | getSmartLinkContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/embeds/{id}/properties` | createSmartLinkProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/embeds/{embed-id}/properties/{property-id}` | getSmartLinkContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/embeds/{embed-id}/properties/{property-id}` | updateSmartLinkPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/embeds/{embed-id}/properties/{property-id}` | deleteSmartLinkPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/embeds/{id}/operations` | getSmartLinkOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/embeds/{id}/direct-children` | getSmartLinkDirectChildren | ⛔ omitted | Smart Links: separate content type, not requested. |
| GET | `/embeds/{id}/descendants` | getSmartLinkDescendants | ⛔ omitted | Smart Links: separate content type, not requested. |
| GET | `/embeds/{id}/ancestors` | getSmartLinkAncestors | ⛔ omitted | Smart Links: separate content type, not requested. |
| POST | `/folders` | createFolder | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| GET | `/folders/{id}` | getFolderById | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| DELETE | `/folders/{id}` | deleteFolder | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| GET | `/folders/{id}/properties` | getFolderContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/folders/{id}/properties` | createFolderProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/folders/{folder-id}/properties/{property-id}` | getFolderContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/folders/{folder-id}/properties/{property-id}` | updateFolderPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/folders/{folder-id}/properties/{property-id}` | deleteFolderPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/folders/{id}/operations` | getFolderOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/folders/{id}/direct-children` | getFolderDirectChildren | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| GET | `/folders/{id}/descendants` | getFolderDescendants | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| GET | `/folders/{id}/ancestors` | getFolderAncestors | ⛔ omitted | Folders: separate content type, not requested (list-page-children/-descendants still show folder-parented pages). |
| GET | `/pages/{page-id}/versions/{version-number}` | getPageVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/custom-content/{custom-content-id}/versions` | getCustomContentVersions | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/custom-content/{custom-content-id}/versions/{version-number}` | getCustomContentVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/spaces` | getSpaces | ✅ implemented + tested | list-spaces, get-space-by-key |
| POST | `/spaces` | createSpace | ⛔ omitted | Creating spaces is an admin-level, high-blast action not requested (spaces: list/get/by-key only). |
| GET | `/spaces/{id}` | getSpaceById | ✅ implemented + tested | get-space |
| GET | `/spaces/{id}/blogposts` | getBlogPostsInSpace | ✅ implemented + tested | list-space-blogposts |
| GET | `/spaces/{id}/labels` | getSpaceLabels | ⛔ omitted | Space/attachment/custom-content label lists: not requested (page and blogpost labels are covered). |
| GET | `/spaces/{id}/content/labels` | getSpaceContentLabels | ⛔ omitted | Space/attachment/custom-content label lists: not requested (page and blogpost labels are covered). |
| GET | `/spaces/{id}/custom-content` | getCustomContentByTypeInSpace | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/spaces/{id}/operations` | getSpaceOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/spaces/{id}/pages` | getPagesInSpace | ✅ implemented + tested | list-space-pages |
| GET | `/spaces/{space-id}/properties` | getSpaceProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/spaces/{space-id}/properties` | createSpaceProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/spaces/{space-id}/properties/{property-id}` | getSpacePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/spaces/{space-id}/properties/{property-id}` | updateSpacePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/spaces/{space-id}/properties/{property-id}` | deleteSpacePropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/spaces/{id}/permissions` | getSpacePermissionsAssignments | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-permissions` | getAvailableSpacePermissions | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-permissions/transition/combinations` | listSpacePermissionCombinations | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/space-permissions/transition/combinations` | generateSpacePermissionCombinations | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/space-permissions/transition/role-assignments` | bulkAssignSpacePermissionRoles | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/space-permissions/transition/access-removals` | bulkRemoveSpacePermissionAccess | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-permissions/transition/tasks/{taskId}` | getSpacePermissionTransitionTaskStatus | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-roles` | getAvailableSpaceRoles | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/space-roles` | createSpaceRole | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-roles/{id}` | getSpaceRolesById | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| PUT | `/space-roles/{id}` | updateSpaceRole | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| DELETE | `/space-roles/{id}` | deleteSpaceRole | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/space-role-mode` | getSpaceRoleMode | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/spaces/{id}/role-assignments` | getSpaceRoleAssignments | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| POST | `/spaces/{id}/role-assignments` | setSpaceRoleAssignments | ⛔ omitted | Access control / permission administration: could lock people out or expose content; out of scope. Needs a dedicated, reviewed tool set. |
| GET | `/pages/{id}/footer-comments` | getPageFooterComments | ✅ implemented + tested | list-page-footer-comments |
| GET | `/pages/{id}/inline-comments` | getPageInlineComments | ✅ implemented + tested | list-page-inline-comments |
| GET | `/blogposts/{id}/footer-comments` | getBlogPostFooterComments | ✅ implemented + tested | list-blogpost-footer-comments |
| GET | `/blogposts/{id}/inline-comments` | getBlogPostInlineComments | ✅ implemented + tested | list-blogpost-inline-comments |
| GET | `/footer-comments` | getFooterComments | ⛔ omitted | Site-wide comment listing: unbounded and rarely useful; per-page / per-blogpost listings are implemented. |
| POST | `/footer-comments` | createFooterComment | ✅ implemented + tested | create-footer-comment |
| GET | `/footer-comments/{comment-id}` | getFooterCommentById | ✅ implemented + tested | get-footer-comment (+ read inside update-footer-comment) |
| PUT | `/footer-comments/{comment-id}` | updateFooterComment | ✅ implemented + tested | update-footer-comment |
| DELETE | `/footer-comments/{comment-id}` | deleteFooterComment | ✅ implemented + tested | delete-footer-comment |
| GET | `/footer-comments/{id}/children` | getFooterCommentChildren | ✅ implemented + tested | list-footer-comment-replies |
| GET | `/footer-comments/{id}/likes/count` | getFooterLikeCount | ⛔ omitted | Likes: not requested. |
| GET | `/footer-comments/{id}/likes/users` | getFooterLikeUsers | ⛔ omitted | Likes: not requested. |
| GET | `/footer-comments/{id}/operations` | getFooterCommentOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/footer-comments/{id}/versions` | getFooterCommentVersions | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/footer-comments/{id}/versions/{version-number}` | getFooterCommentVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/inline-comments` | getInlineComments | ⛔ omitted | Site-wide comment listing: unbounded and rarely useful; per-page / per-blogpost listings are implemented. |
| POST | `/inline-comments` | createInlineComment | ✅ implemented + tested | create-inline-comment |
| GET | `/inline-comments/{comment-id}` | getInlineCommentById | ✅ implemented + tested | get-inline-comment (+ reads inside update-inline-comment) |
| PUT | `/inline-comments/{comment-id}` | updateInlineComment | ✅ implemented + tested | update-inline-comment |
| DELETE | `/inline-comments/{comment-id}` | deleteInlineComment | ✅ implemented + tested | delete-inline-comment |
| GET | `/inline-comments/{id}/children` | getInlineCommentChildren | ✅ implemented + tested | list-inline-comment-replies |
| GET | `/inline-comments/{id}/likes/count` | getInlineLikeCount | ⛔ omitted | Likes: not requested. |
| GET | `/inline-comments/{id}/likes/users` | getInlineLikeUsers | ⛔ omitted | Likes: not requested. |
| GET | `/inline-comments/{id}/operations` | getInlineCommentOperations | ⛔ omitted | Per-object operation lists: pages/blogposts expose them via get-page/get-blogpost `includeOperations`; others not needed. |
| GET | `/inline-comments/{id}/versions` | getInlineCommentVersions | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/inline-comments/{id}/versions/{version-number}` | getInlineCommentVersionDetails | ⛔ omitted | Version history other than the page version list: low value; list-page-versions covers the update workflow. |
| GET | `/comments/{comment-id}/properties` | getCommentContentProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| POST | `/comments/{comment-id}/properties` | createCommentProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/comments/{comment-id}/properties/{property-id}` | getCommentContentPropertiesById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/comments/{comment-id}/properties/{property-id}` | updateCommentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/comments/{comment-id}/properties/{property-id}` | deleteCommentPropertyById | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/tasks` | getTasks | ⛔ omitted | Tasks: not requested. |
| GET | `/tasks/{id}` | getTaskById | ⛔ omitted | Tasks: not requested. |
| PUT | `/tasks/{id}` | updateTask | ⛔ omitted | Tasks: not requested. |
| GET | `/pages/{id}/children` | getChildPages | ✅ implemented + tested | list-page-children |
| GET | `/custom-content/{id}/children` | getChildCustomContent | ⛔ omitted | Custom content types belong to Connect/Forge apps; not part of the requested scope. |
| GET | `/pages/{id}/direct-children` | getPageDirectChildren | ⛔ omitted | Page-tree direct children incl. folders/whiteboards: list-page-children (pages) and list-page-descendants cover the need. |
| GET | `/pages/{id}/ancestors` | getPageAncestors | ✅ implemented + tested | list-page-ancestors |
| GET | `/pages/{id}/descendants` | getPageDescendants | ✅ implemented + tested | list-page-descendants |
| POST | `/users-bulk` | createBulkUserLookup | ✅ implemented + tested | get-users-bulk |
| POST | `/user/access/check-access-by-email` | checkAccessByEmail | ⛔ omitted | Inviting users / checking access by email is user administration (licensed seats, security); deliberately not exposed. |
| POST | `/user/access/invite-by-email` | inviteByEmail | ⛔ omitted | Inviting users / checking access by email is user administration (licensed seats, security); deliberately not exposed. |
| GET | `/data-policies/metadata` | getDataPolicyMetadata | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/data-policies/spaces` | getDataPolicySpaces | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/classification-levels` | getClassificationLevels | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/spaces/{id}/classification-level/default` | getSpaceDefaultClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| PUT | `/spaces/{id}/classification-level/default` | putSpaceDefaultClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| DELETE | `/spaces/{id}/classification-level/default` | deleteSpaceDefaultClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/pages/{id}/classification-level` | getPageClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| PUT | `/pages/{id}/classification-level` | putPageClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| POST | `/pages/{id}/classification-level/reset` | postPageClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/blogposts/{id}/classification-level` | getBlogPostClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| PUT | `/blogposts/{id}/classification-level` | putBlogPostClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| POST | `/blogposts/{id}/classification-level/reset` | postBlogPostClassificationLevel | ⛔ omitted | Data classification / data-policy administration: governance admin, not requested. |
| GET | `/whiteboards/{id}/classification-level` | getWhiteboardClassificationLevel | ⛔ omitted | Whiteboards: separate content type, not requested. |
| PUT | `/whiteboards/{id}/classification-level` | putWhiteboardClassificationLevel | ⛔ omitted | Whiteboards: separate content type, not requested. |
| POST | `/whiteboards/{id}/classification-level/reset` | postWhiteboardClassificationLevel | ⛔ omitted | Whiteboards: separate content type, not requested. |
| GET | `/databases/{id}/classification-level` | getDatabaseClassificationLevel | ⛔ omitted | Databases: separate content type, not requested. |
| PUT | `/databases/{id}/classification-level` | putDatabaseClassificationLevel | ⛔ omitted | Databases: separate content type, not requested. |
| POST | `/databases/{id}/classification-level/reset` | postDatabaseClassificationLevel | ⛔ omitted | Databases: separate content type, not requested. |
| GET | `/attachments/{id}/thumbnail/download` | getAttachmentThumbnailById | ⛔ omitted | Binary thumbnail download: this app does not stream binaries. |
| GET | `/app/properties` | getForgeAppProperties | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| GET | `/app/properties/{propertyKey}` | getForgeAppProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| PUT | `/app/properties/{propertyKey}` | putForgeAppProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |
| DELETE | `/app/properties/{propertyKey}` | deleteForgeAppProperty | ⛔ omitted | Content/space properties (app key-value storage): not requested, low agent value. |

**Totals: 41 of 252 v2 operations implemented + tested, 211 omitted with a reason. 41 of the 48 tools are v2-only; 7 use v1 (search-content, add-labels, remove-label, upload-attachment, get-current-user, get-user, search-users).**
