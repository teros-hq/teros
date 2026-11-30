# Splitwise (`mca.splitwise`)

Teros app for [Splitwise](https://secure.splitwise.com): shared expenses, groups,
friends, comments and notifications through the Splitwise **API v3.0**
(`https://secure.splitwise.com/api/v3.0`). All 27 documented operations of the
official OpenAPI spec are exposed as tools.

## Terms-of-use caveat (read before enabling)

Splitwise's self-serve API is **explicitly not for commercial or fee-based use**.
Use this app only for personal / non-commercial purposes with your own Splitwise
account. If you need commercial use, you must get permission from Splitwise
first. Teros does not grant any such right.

## Authentication

This app uses a **personal API key** (Splitwise `ApiKeyAuth`, sent as
`Authorization: Bearer <key>`), stored as the user secret
`SPLITWISE_API_KEY`.

1. Sign in at <https://secure.splitwise.com/apps>.
2. Click **Register your application** (any name/description; this gives you a
   consumer key/secret you do not need for this path), then open the app's page.
3. Click **Generate API key** and copy it. It is an access token for your own
   account — treat it like a password. Generating a new key invalidates the old one.
4. In Teros, open the Splitwise app settings and paste it into
   `SPLITWISE_API_KEY`.

A `401` from Splitwise is returned as an actionable error ("API key invalid,
revoked or expired — generate a new one…"); no stack traces are surfaced.

### OAuth 2 (not wired — platform limitation)

Splitwise also supports OAuth 2 (authorization code, `/oauth/authorize`,
`/oauth/token`). The Teros manifest schema allows exactly one `auth.type` per
app (`api-key` **or** `oauth2`), so both cannot be declared in the same app.
Only the API-key path is wired; OAuth 2 is not supported yet.

## Behaviour you should know

- **HTTP 200 does not mean success.** Many Splitwise POST endpoints answer 200
  with `success: false` and/or a non-empty `errors`. Every response is checked;
  such failures are raised as tool errors with the Splitwise message.
- `group_id` **0** means "no group" (expenses outside any group; listed as
  pseudo-group 0 by `list-groups`).
- Expenses need a **subcategory** id from `get-categories`, not a parent.
- `update-expense`: sending `users` **overwrites all shares** of the expense.
- `list-expenses`: `group_id` wins over `friend_id`.
- Money values are decimal strings with at most 2 decimals (`"25.00"`).
- Receipts: the API only exposes them as a read-only field on the expense
  object; there is no documented upload parameter, so none is offered.
- No retries / fallbacks: errors (including 429) surface immediately.

## Tools

| Tool | Splitwise endpoint |
| --- | --- |
| `get-current-user` | `GET /get_current_user` |
| `get-user` | `GET /get_user/{id}` |
| `update-user` | `POST /update_user/{id}` |
| `list-groups` | `GET /get_groups` |
| `get-group` | `GET /get_group/{id}` |
| `create-group` | `POST /create_group` |
| `delete-group` | `POST /delete_group/{id}` |
| `restore-group` | `POST /undelete_group/{id}` |
| `add-user-to-group` | `POST /add_user_to_group` |
| `remove-user-from-group` | `POST /remove_user_from_group` |
| `list-friends` | `GET /get_friends` |
| `get-friend` | `GET /get_friend/{id}` |
| `create-friend` | `POST /create_friend` |
| `create-friends` | `POST /create_friends` |
| `delete-friend` | `POST /delete_friend/{id}` |
| `get-expense` | `GET /get_expense/{id}` |
| `list-expenses` | `GET /get_expenses` |
| `create-expense` | `POST /create_expense` |
| `update-expense` | `POST /update_expense/{id}` |
| `delete-expense` | `POST /delete_expense/{id}` |
| `restore-expense` | `POST /undelete_expense/{id}` |
| `get-comments` | `GET /get_comments` |
| `create-comment` | `POST /create_comment` |
| `delete-comment` | `POST /delete_comment/{id}` |
| `get-notifications` | `GET /get_notifications` |
| `get-currencies` | `GET /get_currencies` |
| `get-categories` | `GET /get_categories` |

Plus the internal `-health-check` (validates the key with `get_current_user`).

Destructive tools carry `destructiveHint`; `delete-group` and `update-user`
(can change the password) are `alwaysAsk`; `delete-comment` is `irreversible`.

## Development

```bash
bun test mcas/mca.splitwise/test/unit      # unit tests (mocked fetch)
bun scripts/generate-mca-tools.ts mca.splitwise   # regenerate tools.json (never hand-edit)
```
