# MCA Runtime Container — Playwright Edition (Option A: baked deps, read-only source)
#
# Same model as docker/images/mca-runtime/Dockerfile, on the Playwright base image
# (Ubuntu/glibc, bundled browsers). The MCA source is mounted READ-ONLY at
# runtime; everything needed is baked into the image, so container boot does
# no `npm install` and no `cp -r` of node_modules:
#   /opt/teros-sdk/{shared,mca-sdk}  → @teros packages (compiled dist + prod deps)
#   /opt/mca-deps/node_modules       → FULL union of MCA deps (incl. the browser
#                                        stack that the generic image excludes)
#
# Build (from repo root):
#   docker build -t teros/mca-runtime-playwright:latest -f mcas/mca.teros.browser/docker/Dockerfile .
#
# Native deps are installed on this same glibc base, so binaries match at runtime.

# ─────────────────────────────────────────────────────────────────
# Stage 1 — builder: bake @teros packages + the full union of MCA deps
# ─────────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579 AS builder

# Toolchain some native modules need to build (node-gyp etc.)
RUN apt-get update && apt-get install -y python3 make g++ && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# --- @teros/shared and @teros/mca-sdk: build from source (dist is NOT tracked
# in git, so we compile it here instead of trusting the host's build output) ---
COPY packages/shared  /opt/teros-sdk/shared
COPY packages/mca-sdk /opt/teros-sdk/mca-sdk

RUN cd /opt/teros-sdk/shared && \
    npm install --no-audit --no-fund --legacy-peer-deps && \
    npm run build && \
    npm prune --omit=dev --legacy-peer-deps

RUN cd /opt/teros-sdk/mca-sdk && \
    node -e "const p=require('./package.json'); if(p.dependencies) delete p.dependencies['@teros/shared']; require('fs').writeFileSync('package.json', JSON.stringify(p,null,2))" && \
    npm install --no-audit --no-fund && \
    mkdir -p node_modules/@teros && \
    ln -sfn /opt/teros-sdk/shared node_modules/@teros/shared && \
    npm run build && \
    npm prune --omit=dev && \
    mkdir -p node_modules/@teros && \
    ln -sfn /opt/teros-sdk/shared node_modules/@teros/shared

# --- Full union of MCA deps (incl. browser stack) -> /opt/mca-deps/node_modules ---
# Generated on the host by scripts/gen-mca-union-deps.mjs (COPYd as a single file
# so this install layer only re-runs when a dependency changes). Browsers are
# already in the base image, so skip re-downloading them.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY mcas/mca.teros.browser/docker/deps.generated.json /opt/mca-deps/package.json

RUN cd /opt/mca-deps && npm install --omit=dev --no-audit --no-fund && \
    mkdir -p node_modules/@teros && \
    ln -sfn /opt/teros-sdk/shared  node_modules/@teros/shared && \
    ln -sfn /opt/teros-sdk/mca-sdk node_modules/@teros/mca-sdk

# ─────────────────────────────────────────────────────────────────
# Stage 2 — runtime
# ─────────────────────────────────────────────────────────────────
FROM mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579

RUN apt-get update && apt-get install -y curl git openssh-client && rm -rf /var/lib/apt/lists/*
RUN npm install -g tsx typescript

WORKDIR /app
RUN mkdir -p /app/mca

# Baked SDK + deps (COPY preserves the @teros symlinks)
COPY --from=builder /opt/teros-sdk /opt/teros-sdk
COPY --from=builder /opt/mca-deps  /opt/mca-deps

# Same entrypoint as the base runtime
COPY docker/images/mca-runtime/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

ENV MCA_TRANSPORT=http
ENV MCA_HTTP_PORT=3000
ENV MCA_HTTP_HOST=0.0.0.0
ENV NODE_ENV=production
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

RUN cd /opt/mca-deps && node -e "(async () => { for (const m of ['playwright', 'playwright-core']) { const b = await require(m).chromium.launch({ args: ['--no-sandbox'] }); console.log(m, require(m + '/package.json').version, 'launches', b.version()); await b.close(); } })().catch((e) => { console.error('Chromium does not start in this image; the Playwright client must be the version of the base image browsers: ' + e.message.split('\\n')[0]); process.exit(1); })"

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
  CMD curl -f -4 http://localhost:3000/health || exit 1

ENTRYPOINT ["/entrypoint.sh"]
