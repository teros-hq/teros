# Monday.com Credentials

This MCA is experimental and disabled in the catalog (an instance can enable it
with `TEROS_ENABLE_MCAS`). It runs in the MCA runtime and reads the token from the
system secret `MONDAY_API_TOKEN` (or `MONDAY_API_TOKEN` in its environment).
Without one, every tool answers that the app is not configured.

## How to get the token

1. Go to Monday.com
2. Click your avatar > Developers > My access tokens
3. Generate a new token
4. Export it: `MONDAY_API_TOKEN=your_token_here`
