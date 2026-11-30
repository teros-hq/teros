# mca.teros.conversations

Access and search past conversations and messages from the Teros database.

## Overview

This MCA gives agents access to conversation history and lets them work on it,
enabling them to:
- Search for information mentioned in past conversations
- Remember context from previous discussions
- Find decisions or agreements made earlier
- Open a conversation, send a message and rename it
- Import a chat-uploaded file into the agent workspace
- Redact text by value across conversations

## Tools

### search-messages

Search for text across all past conversations.

```json
{
  "query": "project deadline",
  "limit": 50
}
```

Returns matches grouped by channel with context snippets.

### list-channels

List past conversations with metadata.

```json
{
  "status": "active",
  "limit": 20
}
```

### get-channel-messages

Get messages from a specific conversation.

```json
{
  "channelId": "ch_abc123",
  "limit": 50,
  "textOnly": true
}
```

### get-channel-summary

Get a quick summary of a conversation without all messages.

```json
{
  "channelId": "ch_abc123"
}
```

### create-conversation

Create a new conversation with an agent.

### send-message

Send a message to an existing conversation.

### rename-channel

Rename a conversation.

### import-attachment

Copy a chat-uploaded file into the agent workspace volume.

### redact-by-value

Replace a value wherever it appears in past messages.

## Security

- Only accesses conversations owned by the authenticated user
- Current channel is automatically excluded to prevent recursion
- Uses WebSocket communication with backend (no direct DB access)

## Architecture

```
Agent → MCA (HTTP) → Backend (WebSocket) → MongoDB
```

The MCA communicates with the backend via WebSocket using the `query_conversations` message type. The backend validates ownership and performs the actual database queries.

## Configuration

This is a system MCA that requires no user configuration. It uses the WebSocket connection established by the MCA runtime.

Environment variables (set by runtime):
- `MCA_APP_ID` - The app instance ID
- `MCA_WS_URL` - WebSocket URL for backend connection

When the runtime also provides `MCA_CHANNEL_ID`, that channel is excluded from
the results to prevent recursion.
