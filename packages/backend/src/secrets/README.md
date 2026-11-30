# Secrets Manager

Centralized manager for system secrets and credentials.

## File structure

```
.secrets/
├── system/
│   ├── anthropic.json       # Anthropic credentials
│   ├── openai.json          # OpenAI credentials
│   ├── database.json        # MongoDB credentials
│   └── auth.json            # Authentication secrets
│
└── mcas/
    ├── mca.perplexity/
    │   └── credentials.json
    └── mca.google.gmail/
        └── credentials.json
```

## API

### Basic usage

```typescript
import { secretsManager } from './secrets/secrets-manager';

// Load all secrets at boot
await secretsManager.load();

// Read system secrets
const anthropicKey = secretsManager.requireSystem('anthropic').apiKey;
const dbUri = secretsManager.system('database').uri;

// Read an MCA's secrets
const perplexityKey = secretsManager.mca('mca.perplexity').apiKey;

// Check whether a secret exists
if (secretsManager.hasSystem('openai')) {
  const openaiKey = secretsManager.system('openai').apiKey;
}

// Reload secrets (hot-reload)
await secretsManager.reload();
```

### File format

#### `.secrets/system/database.json`
```json
{
  "uri": "mongodb://localhost:27017",
  "database": "teros"
}
```

#### `.secrets/system/auth.json`
```json
{
  "sessionTokenSecret": "your-secret-key-here"
}
```

#### `.secrets/mcas/mca.perplexity/credentials.json`
```json
{
  "apiKey": "pplx-..."
}
```

## Validation

The SecretsManager checks that:
- ✅ The files exist
- ✅ They are valid JSON
- ✅ They contain the required keys
- ✅ The values are not empty

## Errors

When a required secret is missing:
```
Error: Required system secret 'database' not found. Expected file: .secrets/system/database.json
```

When a key is missing from the file:
```
Error: Missing required key 'apiKey' in secret 'openai'
```

## Security

- ❌ Do NOT commit `.secrets/` files to git (included in .gitignore)
- ✅ Use 600 permissions on secret files
- ✅ Keep encrypted backups
- ✅ Rotate secrets regularly
