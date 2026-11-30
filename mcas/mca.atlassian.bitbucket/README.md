# Bitbucket Cloud MCA

Bitbucket Cloud as a **GitHub-shaped** Teros app: same tool names where Bitbucket has the same concept, an explicit
verdict for everything else. 30 tools + `-health-check` (mca.github ships 71 entries).

- API: `https://api.bitbucket.org/2.0` (official swagger: `https://api.bitbucket.org/swagger.json`)
- Auth: Bitbucket's own OAuth consumer flow, Bearer token, **no Atlassian cloudId**
- Tests: `bun test` (101 contract tests, fetch mocked) · `tools.json` and `i18n/en.json` are generated (`bun scripts/generate-mca-tools.ts mca.atlassian.bitbucket`, `bun scripts/generate-mca-i18n.ts`)

## Auth decision

| Question | Verdict | Evidence |
|---|---|---|
| Does Bitbucket Cloud use the Atlassian `cloudId` / `api.atlassian.com/ex/...` gateway / `accessible-resources`? | **No.** There is no cloudId layer. | Official swagger: `host: api.bitbucket.org`, `basePath: /2.0`, `securityDefinitions.oauth2 = accessCode, authorizationUrl https://bitbucket.org/site/oauth2/authorize, tokenUrl https://bitbucket.org/site/oauth2/access_token`. Unauthenticated probes of `api.bitbucket.org/2.0/...` answer directly. The workspace slug (path segment of every call) plays the role Jira's "site" plays. `mca.atlassian.jira`'s shared Atlassian layer is **not** reused. |
| Manifest auth type | `oauth2`, provider `bitbucket` (like mca.clickup). | `github-app` has no installation model here and `api-key` would lose refresh/rotation. |
| App passwords (Basic auth `username:app_password`) | **Not supported by this app.** The manifest cannot express oauth2 + basic together and we do not hack both. The swagger still lists `basic` ("only with username and app password"). The search endpoint additionally rejects app passwords outright. | Path chosen: OAuth consumer only. |
| Workspace | `BITBUCKET_WORKSPACE` optional extra field (default workspace) or `workspace` per call; never guessed. | `selectWorkspace` in `src/lib/bitbucket-client.ts`. |

### Setup (workspace admin, once)

1. Bitbucket → Workspace settings → **OAuth consumers → Add consumer**. Callback URL = the Teros OAuth callback. Tick **"This is a private consumer"** (confidential: we use a client secret).
2. Consumer **permissions** (Bitbucket takes scopes from the consumer configuration): Account: Read · Repositories: Read, Write, Admin · Pull requests: Read, Write · Pipelines: Read, Write.
3. Put `CLIENT_ID` / `CLIENT_SECRET` in the app's system secrets.

### Token endpoint

Token exchange uses HTTP Basic client auth (provider `bitbucket` in
`mca-oauth.ts`).

## github-tool → bitbucket-tool mapping (all 71 entries of mca.github)

Legend: **mirrored** = same name, same job · **renamed** = Bitbucket concept, different name · **adapted** = same name, behaviour differs (stated) · **n/a** = not applicable, reason given · **extra** = Bitbucket-only addition.

| # | github tool | bitbucket tool | verdict | notes |
|---|---|---|---|---|
| 1 | `-health-check` | `-health-check` | mirrored | `GET /user`; AUTH_REQUIRED / AUTH_INVALID / RATE_LIMITED |
| 2 | `list-repos` | `list-repos` | mirrored | `GET /repositories/{workspace}`; `role`, `sort`, paging |
| 3 | `get-repo` | `get-repo` | mirrored | |
| 4 | `create-repo` | `create-repo` | adapted | `POST /repositories/{workspace}/{slug}`; `alwaysAsk`; project by key |
| 5 | `list-issues` | — | **n/a** | Issue tracker API retired: `GET .../issues` → **HTTP 410 "CHANGE-3071 - Functionality has been deprecated"** (live), and no issue path exists in the swagger |
| 6 | `get-issue` | — | **n/a** | same |
| 7 | `create-issue` | — | **n/a** | same |
| 8 | `update-issue` | — | **n/a** | same |
| 9 | `add-issue-comment` | — | **n/a** | same (PR comments are `create-pr-review`) |
| 10 | `add-labels-to-issue` | — | **n/a** | same; moreover Bitbucket issues never had labels (only kind/priority/component/milestone/version) |
| 11 | `search-issues` | — | **n/a** | same |
| 12 | `list-pulls` | `list-pulls` | adapted | `state` open/closed/all → OPEN / MERGED+DECLINED+SUPERSEDED / all |
| 13 | `get-pull` | `get-pull` | mirrored | |
| 14 | `create-pull` | `create-pull` | mirrored | `head`/`base`/`body` kept; reviewers are account **UUIDs** (no usernames) |
| 15 | `merge-pull` | `merge-pull` | adapted | `alwaysAsk`, consequence in description; `merge_strategy` is Bitbucket's native enum; **202 = merge queue** reported as `queued` |
| 16 | `list-pr-files` | `list-pr-files` | mirrored | `.../diffstat` (no patch text) |
| 17 | `list-pr-commits` | `list-pr-commits` | mirrored | |
| 18 | `list-pr-review-comments` | `list-pr-review-comments` | adapted | `.../comments`: includes general + inline + replies (no separate review-comment collection) |
| 19 | `request-reviewers` | `request-reviewers` | adapted | no dedicated endpoint: read PR → `PUT` full document with union of reviewers. No team reviewers |
| 20 | `create-pr-review` | `create-pr-review` | adapted | APPROVE → `POST /approve`; REQUEST_CHANGES → `POST /request-changes` (distinct state, verified in swagger); COMMENT → comment. No review object, not atomic (errors name already-posted comment ids). No `commit_id` |
| 21 | `list-branches` | `list-branches` | mirrored | `refs/branches` |
| 22 | `get-branch` | `get-branch` | mirrored | |
| 23 | `create-branch` | `create-branch` | adapted | Bitbucket needs a commit hash: head of `from_branch` (or repo main branch, resolved not guessed) or explicit `target_hash` |
| 24 | `list-commits` | `list-commits` | adapted | without `branch` = all branches (git log --all); `path`, `exclude` |
| 25 | `get-commit` | `get-commit` | mirrored | |
| 26 | `compare-commits` | `compare-commits` | adapted | `BASE...HEAD` → `diffstat/HEAD..BASE?topic=true` (live-verified orientation) + commits; optional unified `patch`; no ahead_by/behind_by |
| 27 | `list-workflows` | — | **n/a** | Bitbucket has ONE `bitbucket-pipelines.yml` per repo; there is no workflow-definition resource to list |
| 28 | `list-workflow-runs` | `list-pipelines` | renamed | `GET .../pipelines` |
| 29 | `get-workflow-run` | `get-pipeline` | renamed | |
| 30 | `list-workflow-run-jobs` | `list-pipeline-steps` | renamed | step ≈ job |
| 31 | `trigger-workflow` | `trigger-pipeline` | renamed | `POST .../pipelines`; `alwaysAsk`; description: runs the YAML now, consumes build minutes, deploy steps change environments; no `workflow_id`, optional custom `pipeline` name + variables |
| 32 | `rerun-workflow-run` | — | **n/a** | No rerun endpoint in the API (UI "Rerun" only). Triggering a new pipeline on the same ref is `trigger-pipeline`; not presented as a rerun |
| 33 | `cancel-workflow-run` | `stop-pipeline` | renamed | `POST .../stopPipeline`; `alwaysAsk` |
| 34 | `list-releases` | — | **n/a** | Bitbucket Cloud has no releases API (tags exist; not faked with tags). `downloads` are repo artifacts, not releases |
| 35 | `create-release` | — | **n/a** | same |
| 36 | `get-file-content` | `get-file-content` | adapted | `GET .../src/{ref}/{path}`: `?format=meta` first (file vs `commit_directory`, size), then raw bytes; binary → base64; >1 MB refused; LFS redirect not followed |
| 37 | `create-or-update-file` | `create-or-update-file` | adapted | `POST .../src` is **multipart/form-data**, NOT JSON (file field named after the path, `message`, `branch`, `parents`, `author`). No blob-sha. `alwaysAsk` (writes a commit) |
| 38 | `search-repos` | `search-repos` | adapted | within ONE workspace (`q=name ~ ...`); no cross-workspace repo search exists |
| 39 | `search-code` | `search-code` | adapted | `POST /workspaces/{ws}/codesearch` (old `GET .../search/code` deprecated 2026-11-01). One workspace only |
| 40 | `get-installation-context` | `get-workspace-context` | renamed | no app installation; returns user + pinned default workspace + `GET /user/workspaces` |
| 41 | `get-user` | `get-user` | mirrored | `GET /user` |
| 42 | `get-rate-limit` | — | **n/a** | no rate-limit endpoint in the API (no path in the swagger). 429 + `Retry-After` are surfaced by the error mapper |
| 43 | `dispatch-event` | — | **n/a** | GitHub `repository_dispatch`; Bitbucket has no equivalent (webhooks are outbound only) |
| 44–71 | `clone-repo`, `git-status`, `git-add`, `git-commit`, `git-push`, `git-checkout`, `git-rm`, `git-mv`, `git-read-file`, `git-write-file`, `git-list-files`, `git-pull`, `git-diff`, `git-log`, `git-batch-commit`, `git-stash`, `git-merge`, `git-rebase`, `git-reset`, `git-cherry-pick`, `git-config`, `git-tag`, `git-remote`, `git-blame`, `git-bisect`, `git-fetch`, `git-cleanup`, `-cleanup-agent-clones` (28) | — | **not shipped (extraction needed)** | see below |
| — | — | `get-pipeline-step-log` | **extra** | `GET .../steps/{uuid}/log`, last `tail_chars` only |

Count (71 mca.github entries): **24** same name (mirrored or adapted, incl. `-health-check`) + **6** renamed (5 pipeline tools, `get-workspace-context`) + **13** not-applicable (7 issue tools, `list-workflows`, `rerun-workflow-run`, 2 release tools, `get-rate-limit`, `dispatch-event`) + **28** local git/clone entries not shipped = 71. Registered here: 31 = 24 + 6 + 1 extra (`get-pipeline-step-log`).

### Local git tools (rows 44–71): welded to GitHub — not copied

They are **not** provider-agnostic in `mca.github` today. Evidence (`mcas/mca.github/src`):

- `lib/git-local.ts` (1002 lines): clone layout `<ws>/<owner>/<repo>`, `githubSlugFromUrl` (hard-coded `github.com` regexes), `GITHUB_REMOTE_URL_RE`, GitHub token redaction patterns.
- `tools/clone-repo.ts`, `git-push.ts`, `git-pull.ts`, `git-fetch.ts`: resolve the GitHub App user token (`lib/github-user-token.ts`) and call `assertRemoteIsGithubHttps`; push errors speak of the Workflows permission and the 100 MB GitHub limit.
- `tools/git-remote.ts`: accepts **only** `https://github.com/...` URLs on purpose (token-exfiltration guard).
- `lib/git-identity.ts`: commit identity from `GET /user` + `users.noreply.github.com`.
- `lib/clone-cleanup.ts`: pushes unsaved work to `teros/saved/...` on GitHub before deleting a clone.
- Genuinely generic already: `lib/repo-lock.ts`, `lib/git-call-budget.ts`, `lib/git-agent.ts`, `tools/_locked.ts` (lock/budget/agent plumbing) and the 20 pure-local tools whose only GitHub coupling is the error classifier and the path resolver.

Local git tools are not shipped; use `mca.teros.bash` for git, or the REST
tools here for single-file work (`get-file-content`, `create-or-update-file`).

## Endpoint coverage (Bitbucket REST 2.0)

34 operations (method + path) are used; 33 exist verbatim in the official swagger (checked programmatically against `swagger.json`, 2026-11-19). The 34th, root directory listing `GET .../src/{ref}/`, is not a separate swagger path (the spec only has `src/{commit}/{path}`) and was verified live instead (HTTP 200).

| Area | Endpoint | Tool | Verified |
|---|---|---|---|
| user | `GET /user` | get-user, health | spec |
| user | `GET /user/workspaces` | get-workspace-context | spec |
| repos | `GET /repositories/{ws}` | list-repos, search-repos | spec + live (public) |
| repos | `GET,POST /repositories/{ws}/{repo}` | get-repo, create-repo | spec |
| PRs | `GET,POST .../pullrequests` | list-pulls, create-pull | spec + live list |
| PRs | `GET,PUT .../pullrequests/{id}` | get-pull, request-reviewers | spec |
| PRs | `POST .../pullrequests/{id}/merge` | merge-pull | spec |
| PRs | `GET .../{id}/diffstat`, `/commits`, `/comments` | list-pr-files, list-pr-commits, list-pr-review-comments | spec |
| PRs | `POST .../{id}/comments`, `/approve`, `/request-changes` | create-pr-review | spec |
| branches | `GET,POST .../refs/branches`, `GET .../refs/branches/{name}` | list/create/get-branch | spec + live (slash names) |
| commits | `GET .../commits[/{rev}]`, `GET .../commit/{hash}` | list-commits, get-commit | spec + live |
| commits | `GET .../diffstat/{spec}`, `GET .../diff/{spec}` | compare-commits | spec + live (diffstat) |
| pipelines | `GET,POST .../pipelines` | list-pipelines, trigger-pipeline | spec + live list |
| pipelines | `GET .../pipelines/{uuid}`, `/steps`, `/steps/{step}/log`, `POST /stopPipeline` | get-pipeline, list-pipeline-steps, get-pipeline-step-log, stop-pipeline | spec + live (get) |
| files | `GET .../src/{ref}/{path}` (+`?format=meta`), `GET .../src/{ref}/` | get-file-content | spec + live |
| files | `POST .../src` (multipart form) | create-or-update-file | spec |
| search | `POST /workspaces/{ws}/codesearch` | search-code | spec |

**Deliberately not implemented** (kept out of a GitHub mirror): branch/tag deletion, repo/PR delete or decline, PR task/comment edit/delete, commit statuses, deployments, webhooks, snippets, wiki, downloads, branch restrictions/branching model, pipeline variables/schedules/runners/caches, projects/workspace admin, members/permissions. GitHub's tool surface has no counterpart for them either, and several (variables, restrictions) are secrets/admin surface a mirror should not open silently.

## What could not be verified without credentials

Everything here is covered by mocked-fetch contract tests (URL, method, query, body/form) and, where marked "live", by unauthenticated reads of a public repository. Not verified against a real consumer token:

1. The OAuth dance itself: Basic client auth at the token endpoint, whether the `scope` parameter sent in the authorize URL is accepted/ignored (Bitbucket takes scopes from the consumer config), refresh-token rotation.
2. All write endpoints: `create-repo`, `create-pull`, `merge-pull` (body sent **without** `type`; the swagger lists it as required — if Bitbucket enforces it the 400 is surfaced verbatim), `request-reviewers` (PUT replacement semantics: we resend title/description/destination/close_source_branch), `create-pr-review` (inline `to` line semantics), `create-branch`, `trigger-pipeline`, `stop-pipeline`, `create-or-update-file` (multipart field naming; hash parsed from `Location`).
3. `search-code`: the new endpoint rejects "legacy Bitbucket OAuth not migrated to identity" with 403 (spec text). A classic bitbucket.org consumer token may hit that; the error is passed through unchanged.
4. Private-repo reads, scope names reported by `x-accepted-oauth-scopes`, merge-queue 202 flow, LFS redirects, `Retry-After` handling.
5. The Bitbucket changelog page is JS-rendered and could not be fetched; the issue-tracker retirement rests on the live HTTP 410 + absence from the swagger, not on the changelog text.

## Error policy

No retries, no fallbacks, no swallowed catches. Bitbucket's `{type:"error", error:{message, detail, fields}}` is returned verbatim inside a message that adds the remedy (401 reconnect, 403 accepted scopes from `x-accepted-oauth-scopes`, 404 slugs, 410 retired, 429 `Retry-After`). Path segments are validated (`SLUG_RE`, dot-segment and query-in-path rejection) before any request. Redirects are never followed (the token must not leave `api.bitbucket.org`).
