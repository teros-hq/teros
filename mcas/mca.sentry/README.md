# Sentry MCA

Monitor errors, issues, and performance in your applications using the Sentry API.

## Features

- 🏢 List organizations and projects
- 🐛 List and search issues (errors/problems)
- 📋 Get detailed issue information
- 📊 List and view events (individual error occurrences)
- 🔍 Get full stack traces
- ✅ Resolve issues
- 🔕 Ignore issues

## Setup

### 1. Get your Sentry Auth Token

1. Go to [Sentry Auth Tokens](https://sentry.io/settings/account/api/auth-tokens/)
2. Click "Create New Token"
3. Select the following scopes:
   - `org:read` - To list organizations and projects
   - `project:read` - To read project data
   - `event:read` - To read events and issues
   - `event:write` - To resolve/ignore issues
4. Copy the token

### 2. Configure credentials

Create the credentials file at `.secrets/mcas/mca.sentry/credentials.json`:

```json
{
  "APIKEY": "sntryu_xxxxx...",
  "ORGANIZATION": "my-org"
}
```

`ORGANIZATION` is optional; it sets the default organization.

## Tools

| Tool | Description |
|------|-------------|
| `sentry-list-organizations` | List all organizations you have access to |
| `sentry-list-projects` | List all projects in an organization |
| `sentry-list-issues` | List issues with optional filters (status, query) |
| `sentry-get-issue` | Get detailed information about a specific issue |
| `sentry-list-events` | List events for an issue |
| `sentry-get-event` | Get full event details including stack trace |
| `sentry-resolve-issue` | Mark an issue as resolved |
| `sentry-ignore-issue` | Ignore an issue (stop notifications) |

## Usage Examples

### List unresolved issues
```
sentry-list-issues(organization: "my-org", query: "is:unresolved")
```

### Get issue details
```
sentry-get-issue(issueId: "12345")
```

### Get event with stack trace
```
sentry-get-event(organization: "my-org", project: "my-project", eventId: "abc123")
```

### Resolve an issue
```
sentry-resolve-issue(issueId: "12345")
```
