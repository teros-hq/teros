# mca.microsoft.onenote

Read and write OneNote notebooks, sections and pages through the Microsoft Graph API.

## Features

- List notebooks, section groups, sections and pages
- Create notebooks, sections and pages
- Read and replace page content
- Append to a page
- Copy and delete pages
- Search pages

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

Then save the client in `.secrets/mcas/mca.microsoft.onenote/credentials.json`:

```json
{
  "CLIENT_ID": "<Application (client) ID>",
  "CLIENT_SECRET": "<client secret value>",
  "REDIRECT_URIS": ["https://<your-backend>/auth/mca/callback"]
}
```

Finally open the OneNote app in Teros and click **Connect**.

## Scopes

- `openid`
- `profile`
- `email`
- `offline_access`
- `User.Read`
- `Notes.Read`
- `Notes.ReadWrite`
- `Notes.Read.All`
- `Notes.ReadWrite.All`
- `Notes.Create`

## Secrets

System secrets (`.secrets/mcas/mca.microsoft.onenote/credentials.json`):
`CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URIS`.

User tokens (`ACCESS_TOKEN`, `REFRESH_TOKEN`, `EXPIRY_DATE`) are stored by Teros
per user after the OAuth connect.

## Tools (15 + health check)

| Tool | Description |
|------|-------------|
| `-health-check` | Verify credentials and Graph connectivity |
| `list-notebooks` | List notebooks |
| `get-notebook` | Get notebook details |
| `create-notebook` | Create a notebook |
| `list-sections` | List sections |
| `create-section` | Create a section |
| `list-section-groups` | List section groups |
| `list-pages` | List pages |
| `get-page` | Get page metadata |
| `get-page-content` | Get a page's HTML content |
| `create-page` | Create a page |
| `delete-page` | Delete a page |
| `copy-page-to-section` | Copy a page to another section |
| `append-to-page` | Append content to a page |
| `replace-page-content` | Replace a page's content |
| `search-pages` | Search pages |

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
