# Monday.com Credentials

This MCA is experimental and disabled in the catalog. It runs standalone only,
with `MONDAY_API_TOKEN` exported in the environment; the Teros runtime provides
no secret for it (the manifest declares no auth).

## How to get the token

1. Go to Monday.com
2. Click your avatar > Developers > My access tokens
3. Generate a new token
4. Export it: `MONDAY_API_TOKEN=your_token_here`
