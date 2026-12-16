#!/usr/bin/env bash
# First-time development setup: packages, config files, Docker services, database and demo data.
# The same steps as website/src/docs/develop/getting-started.md.
set -euo pipefail

cd "$(dirname "$0")"

yarn --cwd sdk install
yarn --cwd sdk build
yarn --cwd backend install
yarn --cwd frontend install

cd backend
[ -f .env ] || cp .env.example .env
[ -f livekit-server.yaml ] || cp livekit-server.example.yaml livekit-server.yaml

docker compose up -d
yarn migrate
yarn seed
