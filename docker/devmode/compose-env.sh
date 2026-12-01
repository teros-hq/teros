#!/bin/sh
# Developer Mode: add docker-compose.dev.yml to Compose while Developer Mode is on.
#
# Sourced by the docker/*.sh scripts from the install folder. COMPOSE_FILE is not
# written to .env on purpose: Compose would then stop loading the
# docker-compose.override.yml that keeps the databases off the host
# (docker/db-ports.sh). With Developer Mode off this changes nothing.
#
# devmode_compose_env: exports COMPOSE_FILE when data/devmode/enabled exists,
# listing docker-compose.override.yml when it exists at the time of the call.
devmode_compose_env() {
  [ -f data/devmode/enabled ] || return 0
  COMPOSE_FILE=docker-compose.yml
  [ -f docker-compose.override.yml ] && COMPOSE_FILE=$COMPOSE_FILE:docker-compose.override.yml
  COMPOSE_FILE=$COMPOSE_FILE:docker-compose.dev.yml
  export COMPOSE_FILE
}
