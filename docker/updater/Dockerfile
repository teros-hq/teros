# Teros updater — the one-shot container that updates a community install from inside Teros
# (spec UPD, docs/specs/core/updates.md). The backend starts it through the Docker socket; it
# downloads the installer of get.teros.ai and runs it against the install folder, which is
# mounted at the same absolute path as on the host.
#
# The backend image cannot do this: it has docker-cli but not the Compose plugin, and the
# installer also needs bash, curl, git and openssl (proof of concept of 2026-12-02).
#
# Build (from repo root):
#   docker build -t ghcr.io/teros-hq/teros-updater:dev -f docker/updater/Dockerfile .
FROM docker:27-cli

RUN apk add --no-cache bash curl git openssl coreutils procps iproute2 ca-certificates tzdata

COPY docker/updater/run.sh /usr/local/bin/teros-update
RUN chmod 755 /usr/local/bin/teros-update

ENTRYPOINT ["/usr/local/bin/teros-update"]
