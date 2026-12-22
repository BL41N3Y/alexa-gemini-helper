#!/usr/bin/env bash
# Dev driver for the Alexa skills server. Run from the repo root:
#   .claude/skills/run-alexa-gemini-helper/driver.sh <command> [args]
# Commands:
#   up [local|gemini]   build image, start container alexa-dev with ./src mounted (restart = pick up edits)
#   ask "<words>" [--intent X] [--launch] [--json] [--no-screen]   invoke the skill handler in-process
#   curl <path>         GET http://127.0.0.1:3199<path> (e.g. /local/info)
#   shot <path> [out.png] [--show-all]   headless-Chromium screenshot of a page served by alexa-dev
#   logs                tail the container log
#   test                unit tests (node:22-alpine, no host node needed)
#   down                remove alexa-dev
set -euo pipefail
SKILL_DIR=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$SKILL_DIR/../../.." && pwd)
NAME=alexa-dev PORT=3199 IMG=alexa-skill:dev NET=docker-apps
PW_IMG=mcr.microsoft.com/playwright:v1.59.0-noble
declare -A LIVE_UUID=([local]=9xtnlp36sazzjdvbhvd27dyj [gemini]=hqywbvzzac9qvyjpregiuylo)
live() { docker ps --format '{{.Names}}' | grep -m1 "^${LIVE_UUID[$1]}" || { echo "live $1 container not running" >&2; exit 1; }; }
slug() { docker exec "$NAME" printenv SKILL_SLUG; }

cmd=${1:-}; shift || true
case "$cmd" in
up)
  which=${1:-local}; L=$(live "$which")
  docker build -q -t "$IMG" "$REPO" >/dev/null
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  # Copy the live app's env (keys, skill id, LLAMA_URL...) without printing it: mode-600 file, deleted at once.
  ENVF=$(mktemp); chmod 600 "$ENVF"; trap 'rm -f "$ENVF"' EXIT
  docker exec "$L" printenv | grep -E '^(PROVIDER|SKILL_SLUG|ALEXA_SKILL_ID|ALEXA_SKILLS|MODEL|GEMINI_[A-Z_]+|LLAMA_[A-Z_]+|SEARX_URL|LOCAL_SEARCH|TZ)=' > "$ENVF"
  # Mirror live settings + model test results (so the model list isn't "not tested" and llama keeps
  # the same model loaded). Host dir, not tmpfs: tmpfs is wiped by docker restart.
  DATA="$SKILL_DIR/.data"; rm -rf "$DATA"; mkdir -p "$DATA"
  for f in settings.json model-check.json; do docker exec "$L" cat /data/$f > "$DATA/$f" 2>/dev/null || rm -f "$DATA/$f"; done
  docker run -d --name "$NAME" --network "$NET" -p 127.0.0.1:$PORT:3000 --env-file "$ENVF" \
    -v "$DATA:/data" -v "$REPO/src:/app/src:ro" -v "$SKILL_DIR:/drv:ro" "$IMG" >/dev/null
  rm -f "$ENVF"
  for _ in $(seq 30); do curl -fs "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 0.5; done
  docker logs "$NAME" 2>&1 | tail -1 ;;
ask)    docker exec "$NAME" node /drv/invoke.js "$@" ;;
curl)   curl -s -w '\n[HTTP %{http_code}]\n' "http://127.0.0.1:$PORT${1:-/health}" ;;
shot)
  path=${1:-/$(slug)/settings/}; out=${2:-$REPO/.claude/skills/run-alexa-gemini-helper/shot.png}; extra=${3:-}
  docker run --rm --network "$NET" -v alexa-dev-pw:/opt/pw -v "$SKILL_DIR:/drv:ro" -v "$(dirname "$out"):/out" "$PW_IMG" \
    sh -c "[ -d /opt/pw/node_modules/playwright ] || npm i -s --prefix /opt/pw playwright@1.59.0 >/dev/null 2>&1; node /drv/shot.mjs 'http://$NAME:3000$path' '/out/$(basename "$out")' $extra" ;;
logs)   docker logs --tail "${1:-40}" "$NAME" ;;
test)   docker run --rm -v "$REPO:/w:ro" -w /w node:22-alpine node --test test/skill.test.js ;;
down)   docker rm -f "$NAME" >/dev/null && echo removed ;;
*)      sed -n 2,12p "$0"; exit 1 ;;
esac
