# mca.teros.memory

System-level MCA that gives agents conversation memory and a knowledge base.

## Description

Thin client; the backend stores conversations and knowledge in Qdrant with
isolated per-agent collections. The MCA is a system-level app (not user-specific)
and handles:

- Conversation history storage and retrieval
- Knowledge base management
- Importance scoring for conversations
- Semantic search over past conversations and saved knowledge

## Tools (10)

- `memory-health-check` - Report the memory backend status
- `memory-search-conversations` - Search conversation history
- `memory-get-recent-conversations` - List the most recent conversations
- `memory-save-conversation` - Save conversations with importance scoring
- `memory-save-knowledge` - Add knowledge to the knowledge base
- `memory-search-knowledge` - Search the knowledge base
- `memory-get-knowledge-by-category` - Get knowledge by category
- `memory-calculate-importance` - Calculate conversation importance
- `memory-get-context-for-query` - Get relevant context for prompts
- `memory-stats` - Show per-agent memory usage

## Configuration

The keys live in `.secrets/mcas/mca.teros.memory/credentials.json` (see
`credentials.example.json`):

- `openaiApiKey` - OpenAI embeddings key
- `embeddingsBaseUrl` - Embeddings endpoint (use a local Ollama URL to run without an OpenAI key)
- `embeddingsModel` - Embeddings model (default `text-embedding-3-small`)
- `vectorSize` - Vector size, fixed when an agent's collections are first created
- `qdrantUrl` - Qdrant server URL (default `http://qdrant:6333`)
- `qdrantApiKey` - Optional Qdrant API key

## Type

System MCA - shared infrastructure, not user-specific.

## Dependencies

- The backend memory library
- Qdrant vector database
- An embeddings endpoint (OpenAI or a local Ollama)
