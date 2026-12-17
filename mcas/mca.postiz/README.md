# Postiz MCA

Teros app for [Postiz](https://postiz.com) — the open-source social media
scheduler. It talks to the Postiz **Public API** (`/public/v1`) with a personal
API key, so agents can upload media, compose and schedule posts across all
connected channels, and inspect media, posts and notifications.

## UI layer

The app registers three UI resources (best-effort renderings of read-only tool results; they never break a tool call). The host consumes them when the UI layer is wired up:

| Resource | Type | Bound tool | What it renders |
|---|---|---|---|
| `post-calendar` | tree | `list-posts` | Posts grouped by day (label = first line, badge = state) |
| `post-detail` | detail | `get-post` | Overview, content and the per-channel copies with media and settings |
| `media-library` | tree | `list-media` | The media library as a flat browsable tree |

## Authentication

Two user secrets:

| Secret | Required | Meaning |
|---|---|---|
| `POSTIZ_API_KEY` | yes | Personal API key from Postiz → Ajustes → **API** (`Settings → API`). Sent raw in the `Authorization` header (no `Bearer` prefix — Postiz matches the raw value). |
| `POSTIZ_BASE_URL` | no | Base URL of the instance. Default: `https://api.postiz.com` (Postiz cloud). For self-hosted, the **backend API origin** (e.g. `http://localhost:3000`), not the frontend URL. |

## Tools

- `-health-check` — verifies the key and connectivity (`GET /public/v1/is-connected` + `/me`).
- `list-channels` — connected social channels (`GET /public/v1/integrations`).
- `list-groups` — customer groups (`GET /public/v1/groups`).
- `list-media` — paged media library (`GET /public/v1/media`).
- `upload-media` — upload a file (`POST /public/v1/upload`, multipart `file`).
- `upload-media-from-url` — server-side fetch (`POST /public/v1/upload-from-url`).
- `media-status` — processing status of an upload (`GET /public/v1/media/:id/status`).
- `create-post` — draft / schedule / publish now (`POST /public/v1/posts`).
- `list-posts` — posts in a date range (`GET /public/v1/posts`).
- `get-post` — full post chain (`GET /public/v1/posts/:id`).
- `delete-post` — delete a post or a whole group (`DELETE /public/v1/posts/...`).
- `change-post-status` — draft ↔ schedule (`PUT /public/v1/posts/:id/status`).
- `find-slot` — next free slot (`GET /public/v1/find-slot/:id`).
- `get-notifications` — paged notifications (`GET /public/v1/notifications`).
- `get-analytics` — channel or post analytics (`GET /public/v1/analytics/...`).
- `get-integration-settings` — per-provider rules, max length and settings schema.
- `trigger-integration-tool` — call a provider tool on a channel.

## Notes

- `create-post` shape (Postiz `CreatePostDto`): `{ type: draft|schedule|now,
  shortLink, date (ISO), tags: [], posts: [{ integration: { id }, value:
  [{ content, image: [{ id, path }] }], settings: { __type, ... } }] }`. `__type`
  is the channel's network; X also requires `who_can_reply_post`, sent as
  `everyone` when the caller does not set it. One `date` for the whole request;
  a media `image[]` entry references an uploaded media id + path.
- Provider validation errors come back as
  `{ statusCode: 400, provider, name, message }` — surfaced as `BAD_REQUEST`
  with the provider name in the message.
- Only GET requests are retried on transient failures (rate limit / 5xx);
  mutations are never retried automatically.
