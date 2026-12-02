#!/usr/bin/env bash
# Build and verify inside the Linux container (docker/Dockerfile): works on any host with Docker
# (macOS, Linux, Windows via Docker Desktop/WSL). Extra args are passed to the container command.
#   scripts/docker-verify.sh                     # npm run verify (full build + all checks)
#   scripts/docker-verify.sh bash                # shell in the build environment
# The repository is mounted at /work, so dist/ afterwards contains the Linux-built wasm.
# node_modules and the Maven cache live in Docker volumes (host node_modules stay untouched).
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="${IMAGE:-wasm-fop-build}"
docker build -q -t "$IMAGE" -f docker/Dockerfile docker >/dev/null
cmd=("$@"); [[ ${#cmd[@]} -gt 0 ]] || cmd=(bash -c 'pnpm install --frozen-lockfile --silent && npm run -s verify')
exec docker run --rm ${DOCKER_RUN_ARGS:-} \
  -v "$PWD":/work -v wasm-fop-node-modules:/work/node_modules -v wasm-fop-m2:/root/.m2 \
  -e SKIP_BUILD -e BROWSERS -e DPI -e STRICT_BYTES \
  "$IMAGE" "${cmd[@]}"
