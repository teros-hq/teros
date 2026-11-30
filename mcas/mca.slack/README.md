# Slack MCA for Teros

Full Slack workspace integration for the Teros platform.

## Features

- **Channels**: List, get details, create, archive, join, invite users
- **Messages**: Send to channels/DMs/threads, list history, thread replies
- **Reactions**: Add and remove emoji reactions
- **Users**: List workspace members, get profiles by ID or email, check presence
- **Files**: Upload to channels/threads, list workspace files
- **Search**: Search messages and files across the workspace
- **Team Info**: Get workspace details
- **Pins and bookmarks**: Pin messages, manage channel bookmarks
- **Scheduled messages**: Schedule and list messages
- **Lists and canvases**: Create and edit lists and canvases
- **Calls**: Start, update and end calls
- **Remote files**: Manage and share remote files
- **DND and emoji**: Set do-not-disturb, manage custom emoji
- **Slack Connect**: Manage shared-channel invites

## Authentication

OAuth 2.0 with the following scopes:

- `bookmarks:read`
- `bookmarks:write`
- `calls:read`
- `calls:write`
- `canvases:write`
- `channels:history`
- `channels:join`
- `channels:manage`
- `channels:read`
- `channels:write.invites`
- `channels:write.topic`
- `chat:write`
- `chat:write.customize`
- `commands`
- `conversations.connect:manage`
- `conversations.connect:read`
- `conversations.connect:write`
- `incoming-webhook`
- `dnd:read`
- `dnd:write`
- `emoji:read`
- `files:read`
- `files:write`
- `groups:history`
- `groups:read`
- `groups:write`
- `groups:write.invites`
- `im:history`
- `im:read`
- `im:write`
- `links:write`
- `lists:read`
- `lists:write`
- `mpim:history`
- `mpim:read`
- `mpim:write`
- `pins:read`
- `pins:write`
- `reactions:read`
- `reactions:write`
- `remote_files:read`
- `remote_files:share`
- `remote_files:write`
- `search:read`
- `search:read.files`
- `search:read.public`
- `stars:read`
- `stars:write`
- `team.preferences:read`
- `team:read`
- `users.profile:read`
- `users.profile:write`
- `users:read`
- `users:read.email`

## Architecture

- Uses `@slack/web-api` v7.8.0 with built-in rate limiting and retry logic
- HTTP transport via `McaServer` from `@teros/mca-sdk`
- Session caching by access token
- Comprehensive error handling for rate limits, auth errors, missing scopes, etc.

## Main tools (20 of 110)

| Tool | Description |
|------|-------------|
| `-health-check` | Verify credentials and API connectivity |
| `list-channels` | List public/private channels with pagination |
| `get-channel` | Get detailed channel info by ID |
| `create-channel` | Create a new public or private channel |
| `archive-channel` | Archive (close) a channel |
| `join-channel` | Join a public channel |
| `invite-to-channel` | Invite users to a channel |
| `list-users` | List workspace users with pagination |
| `get-user` | Get user profile by ID or email |
| `get-user-presence` | Check user's online status |
| `send-message` | Send message to channel/DM with blocks support |
| `send-thread-reply` | Reply in a message thread |
| `list-messages` | List channel history or thread replies |
| `add-reaction` | Add emoji reaction to a message |
| `remove-reaction` | Remove emoji reaction from a message |
| `upload-file` | Upload and share files to channels/threads |
| `list-files` | List workspace files with filters |
| `search-messages` | Search messages across workspace |
| `search-files` | Search files across workspace |
| `get-team-info` | Get workspace information |

## Rate Limiting

Uses the `@slack/web-api` default retry policy; transient failures on read calls
are retried by `withRetry`.

## Error Handling

All tools handle common Slack errors:
- Rate limits → retry suggestion
- Invalid auth → reconnection prompt
- Missing scopes → permission upgrade prompt
- Channel/user not found → validation error
- Archived channels → unarchive suggestion
