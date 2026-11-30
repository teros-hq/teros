# mca.microsoft.excel

Create and edit Excel workbooks in OneDrive through the Microsoft Graph API.

## Features

- Create, read and recalculate workbooks
- List, add, delete and rename worksheets
- Read and write ranges, used ranges and sorting
- Formatting: borders, column widths, row heights, merged cells, conditional formats, data validation
- Tables and charts
- Comments, hyperlinks and sheet protection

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

Then save the client in `.secrets/mcas/mca.microsoft.excel/credentials.json`:

```json
{
  "CLIENT_ID": "<Application (client) ID>",
  "CLIENT_SECRET": "<client secret value>",
  "REDIRECT_URIS": ["https://<your-backend>/auth/mca/callback"]
}
```

Finally open the Excel app in Teros and click **Connect**.

## Scopes

- `openid`, `profile`, `email`, `offline_access`
- `User.Read`
- `Files.Read`, `Files.ReadWrite`, `Files.Read.All`, `Files.ReadWrite.All`

## Secrets

System secrets (`.secrets/mcas/mca.microsoft.excel/credentials.json`):
`CLIENT_ID`, `CLIENT_SECRET`, `REDIRECT_URIS`.

User tokens (`ACCESS_TOKEN`, `REFRESH_TOKEN`, `EXPIRY_DATE`) are stored by Teros
per user after the OAuth connect.

## Tools (31 + health check)

| Tool | Description |
|------|-------------|
| `-health-check` | Verify credentials and Graph connectivity |
| `create-workbook` | Create a new workbook |
| `get-workbook` | Get workbook metadata |
| `calculate-workbook` | Recalculate all formulas |
| `list-worksheets` | List worksheets |
| `add-worksheet` | Add a worksheet |
| `delete-worksheet` | Delete a worksheet |
| `rename-worksheet` | Rename a worksheet |
| `read-range` | Read a range |
| `read-used-range` | Read the used range |
| `write-range` | Write values to a range |
| `clear-range` | Clear a range |
| `sort-range` | Sort a range |
| `format-range` | Format a range |
| `insert-rows-or-columns` | Insert rows or columns |
| `delete-rows-or-columns` | Delete rows or columns |
| `list-tables` | List tables |
| `add-table` | Add a table |
| `add-table-rows` | Add rows to a table |
| `add-chart` | Add a chart |
| `get-chart-image` | Get a chart image |
| `list-charts` | List charts |
| `delete-chart` | Delete a chart |
| `merge-cells` | Merge cells |
| `set-column-width` | Set a column width |
| `set-row-height` | Set a row height |
| `add-borders` | Add borders |
| `add-conditional-format` | Add conditional formatting |
| `set-data-validation` | Set data validation |
| `add-comment` | Add a comment |
| `add-hyperlink` | Add a hyperlink |
| `protect-sheet` | Protect a worksheet |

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
exponential backoff (up to 3 attempts). This is most common on the Excel
workbook API.
