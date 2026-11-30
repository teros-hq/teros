# mca.teros.email — Email for Teros agents (and people)

System MCA for self-hosted email over **Stalwart (JMAP)**. Each installed
instance **is a mailbox** (`MAIL_ACCOUNT` in the app's user secrets): it reads
folders and messages, sends with its own identity, marks read and destroys.

## Identity model

- `MAIL_ACCOUNT` (user secret, required) — the mailbox of the instance.
- Password: `MAIL_PASSWORD` (user secret, optional — human mailboxes) or
  `derivePassword(MAIL_ACCOUNT, STALWART_MASTER_SECRET)`
  = `base62(HMAC-SHA256(master, 'v1:'+email))[0:32]` (agent mailboxes).
- `MAIL_FROM_NAME` (user secret, optional) — default display name when sending.
- Multi-instance: one app per mailbox (same pattern as gmail).

A Stalwart (JMAP) server is required; mailboxes live on your Stalwart domains.

## Secrets

**System (per mcaId, `SECRET_MCA_*`):**

| Secret | Description |
|---|---|
| `STALWART_BASE_URL` + `STALWART_ADMIN_TOKEN` | Direct transport to Stalwart (e.g. `https://mail.example.com` + its admin API key, Bearer) |
| `STALWART_MASTER_SECRET` | HMAC seed for derivePassword |

## Tools (7 + health check)

**Mail** (scope = the instance's mailbox): `session-info`, `list-folders`,
`list-messages`, `read-message`, `send`, `mark-read`, `destroy`.

**Private:** `-health-check` (config + live session, no secret values).

## Stalwart behaviour respected

1. `Email/query` with a filter fails on this version → `list-messages` uses
   `Email/get ids:null` + client-side filtering/ordering/pagination.
2. JMAP errors inside HTTP 200 → `assertNoJmapErrors` raises them
   (`[JMAP_ERROR]` with the server's literal description).
3. Sending is a 2-method flow with a `#draft` back-reference and
   `onSuccessUpdateEmail` (literal payload of the verified toolkit).

## Development

```bash
tsc --noEmit -p tsconfig.json        # typecheck
```

Regenerate `tools.json` from the repo root:

```bash
bun scripts/generate-mca-tools.ts mca.teros.email
```
