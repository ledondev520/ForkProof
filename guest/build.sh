#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
# Build only after the pinned base has been cached. No registry push.
docker image inspect node:24.12.0-bookworm-slim >/dev/null
docker build --pull=false --network=none --platform=linux/amd64 -t forkproof:0.1.0 .
