# mca.google.drive

Manage Google Drive files and folders: upload, download, share, search and read
content.

## Features

- Browse and search files and folders
- Upload, download, move, copy and delete files
- Create documents and folders
- Share files with permissions
- Read and write document content
- Comments and replies on files
- Multi-instance: each connected Google account is a separate app instance

## Setup

Google OAuth is configured once per platform. Create an OAuth client (type **Web
application**) in the Google Cloud Console and add
`https://<your-backend>/auth/mca/callback` as redirect URI, then save the client
in `.secrets/mcas/mca.google.drive/credentials.json`:

```json
{
  "CLIENT_ID": "...",
  "CLIENT_SECRET": "..."
}
```

Then open the Google Drive app in Teros and click **Connect**.

## Secrets

System secrets (in `.secrets/mcas/mca.google.drive/credentials.json`):

- `CLIENT_ID`
- `CLIENT_SECRET`

User secrets (stored by Teros per user after the OAuth connect):

- `ACCESS_TOKEN`
- `REFRESH_TOKEN`

## Tools (20)

| Tool | Description |
|------------|-------------|
| `-health-check` | Verifies OAuth and connectivity |
| `list-files` | Lists files/folders with filters |
| `get-file` | Gets file/folder information |
| `download-file` | Downloads files from Drive |
| `upload-file` | Uploads files to Drive |
| `create-document` | Creates a Google Docs document |
| `create-folder` | Creates folders |
| `delete-file` | Deletes files/folders |
| `share-file` | Shares files with permissions |
| `search-files` | Searches files by name and content |
| `move-file` | Moves a file to another folder |
| `copy-file` | Copies a file |
| `get-file-content` | Reads a document, sheet or presentation |
| `list-comments` | Lists comments on a file |
| `get-comment` | Gets one comment |
| `create-comment` | Adds a comment |
| `update-comment` | Updates a comment |
| `delete-comment` | Deletes a comment |
| `create-reply` | Replies to a comment |
| `list-replies` | Lists replies to a comment |

## Testing

```bash
bun test mcas/mca.google.drive/
```
