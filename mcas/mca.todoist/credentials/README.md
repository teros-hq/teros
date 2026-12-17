# todoist MCA Credentials

This MCA is experimental and disabled in the catalog (an instance can enable it
with `TEROS_ENABLE_MCAS`). It runs in the MCA runtime and reads the token from the
system secret `TODOIST_API_TOKEN` (or `TODOIST_API_TOKEN` in its environment).
Without one, every tool answers that the app is not configured.

Get the token in Todoist: Settings > Integrations > Developer > API token.
