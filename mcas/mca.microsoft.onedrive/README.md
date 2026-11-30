# mca.microsoft.onedrive

Browse, search and manage files in OneDrive and SharePoint through the Microsoft Graph API.

## Features

- List, search and read files and folders
- Download, upload, convert and version files
- Create folders, copy, move, rename and delete items
- Share links and manage permissions
- Shared-with-me and recent views

## Setup

All Microsoft 365 apps share a single Azure App Registration — the same
`CLIENT_ID` and `CLIENT_SECRET`. Each app is consented separately because the
scopes differ.

1. Go to [Azure Portal > App registrations](https://portal.azure.com/#blade/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)
2. Click **New registration**
3. Set name: **Teros Microsoft 365 Integration**
4. Set **Supported account types** to "Accounts in any organizational directory and personal Microsoft accounts"
5. Set **Redirect URI**: platform **Web**, URI `https://<your-backend>/auth/mca/callback` (for example `https://teros.example.com/auth/mca/callback`)
6. Click **Register**
7. Under **API permissions** > **Add a permission** > **Microsoft Graph** > **Delegated permissions**, add the scopes below
8. Under **Certificates & secrets**, create a client secret and copy its value

Then save the client in `.secrets/mcas/mca.microsoft.onedrive/credentials.json`:

```json
{
  "CLIENT_ID": "<Application (client) ID>",
  "CLIENT_SECRET": "<client secret value>",
  "REDIRECT_URIS": ["https://<your-backend>/auth/mca/callback"]
}
```

Finally open the OneDrive app in Teros and click **Connect**.

## Scopes

- `openid`
- `profile`
- `email`
- `offline_access`
- `User.Read`
- `Files.ReadWrite.All`
- `Sites.Read.All`

## Secrets

System secrets (`.secrets/mcas/mca.microsoft.onedrive/credentials.json`):
`CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URIS`.

User tokens (`ACCESS_TOKEN`, `REFRESH_TOKEN`, `EXPIRY_DATE`) are stored by Teros
per user after the OAuth connect.

## Tools (20 + health check)

| Tool | Description |
|------|-------------|
| `-health-check` | Verify credentials and Graph connectivity |
| `list-items` | List the items in a drive or folder |
| `get-item` | Get item metadata |
| `search-items` | Search files and folders |
| `download-file` | Download a file |
| `get-file-content` | Read a file's content |
| `convert-file` | Convert a file to another format |
| `upload-file` | Upload a file |
| `create-folder` | Create a folder |
| `copy-item` | Copy an item |
| `move-item` | Move an item |
| `rename-item` | Rename an item |
| `delete-item` | Delete an item |
| `create-share-link` | Create a sharing link |
| `invite-people` | Invite people to an item |
| `list-permissions` | List permissions on an item |
| `remove-permission` | Remove a permission |
| `list-shared-with-me` | List items shared with the user |
| `list-recent` | List recently used items |
| `get-drive-info` | Get drive information |
| `list-versions` | List file versions |

## Token refresh

The shared Graph client:

- Proactively refreshes tokens when `EXPIRY_DATE` is within 60 seconds of expiring
- Reactively refreshes on a mid-flight 401 (one retry, then surfaces "reconnect")
- Persists refreshed tokens via `updateUserSecrets` so subsequent calls don't re-refresh
- Microsoft refresh tokens are valid for ~90 days of inactivity before expiring

## Troubleshooting

### "Missing scope" errors (403 accessDenied)

The error message names the specific missing scope. Reconnect the app to grant
it, and make sure the scope is registered in the Azure App Registration.

### "Reconnect your account" (401 after refresh)

The refresh token has expired (90 days idle) or been revoked. Reconnect your
Microsoft account.

### Throttling (429)

The Graph client retries 429 responses with `Retry-After` support and
exponential backoff (up to 3 attempts).
