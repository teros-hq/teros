#!/usr/bin/env bash
# Run acceptance tests (Cucumber) inside the test environment
set -e

cd "$(dirname "$0")/../.."

docker compose -f docker-compose.test.yml exec backend pnpm --filter @teros/e2e cucumber
