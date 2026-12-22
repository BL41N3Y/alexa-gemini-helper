---
name: run-alexa-gemini-helper
description: Run, start, test, screenshot or debug the self-hosted Alexa skills server (Gemini Assistant / Local Assistant). Ask the skill a question in-process, curl its routes, screenshot the settings page or hub, run unit tests.
---

# Run the Alexa skills server

One Express app (`src/server.js`) serves two Alexa skills, picked by `PROVIDER`:
- **Gemini Assistant**: slug `gemini`, answers with Google Gemini.
- **Local Assistant**: slug `local`, `PROVIDER=llama`, answers with llama.cpp plus SearXNG search.

How each part is driven:
- **Server:** `driver.sh` runs it as the container `alexa-dev` on the homelab host.
- **Pages:** headless Chromium in the Playwright image.
- **Skill logic:** `invoke.js`, which calls the real handler directly.

Paths are relative to the repo root.

Prerequisites: Docker, plus the live Coolify containers for the skill you run (the driver copies their env and `/data`). Host `node` is **not** installed and is not needed.

## Run (agent path)

```bash
D=.claude/skills/run-alexa-gemini-helper/driver.sh
$D up local                      # or: $D up gemini. Builds alexa-skill:dev, starts alexa-dev on 127.0.0.1:3199
$D ask --launch                  # welcome: speech + APL token local-welcome
$D ask is the capital of France  # real model answer, APL token local-answer, timing
$D ask --no-screen "what's the weather in Brisbane today"   # Echo Dot: card, no APL; triggers SearXNG search
$D ask --json what time is it    # full response envelope (APL document included)
$D curl /local/info              # any GET route, prints [HTTP code]
$D shot /local/settings/         # -> .claude/skills/run-alexa-gemini-helper/shot.png, prints model list + console errors
$D shot /local/settings/ .claude/skills/run-alexa-gemini-helper/shot-all.png --show-all   # include hidden (broken) models
$D shot /settings/ .claude/skills/run-alexa-gemini-helper/shot-hub.png                     # skills hub
$D logs 20
$D test                          # 9 unit tests in node:22-alpine
$D down
```

- **`./src` is mounted read-only.** After editing, run `$D up local` again (or `docker restart alexa-dev`). For an HTML/settings change, just run `shot` again after the restart.
- **`ask` flags:** `--intent AskWhoIntent` changes the intent; without it the intent is `AskWhatIntent`, so "is the capital…" becomes "what is the capital…". `--launch` sends a LaunchRequest. `--no-screen` drops APL, like an Echo Dot.

## Gotchas

- **`POST /<slug>/alexa` can't be driven locally.** It checks Amazon's request signature and timestamp, so unsigned calls get 400. In dev, GET returns 404. That's why `ask` calls `buildSkill(SKILL_ID).invoke()` in-process instead: same handler, same real Gemini/llama calls.
  - For a true end-to-end test you need the SMAPI simulator (the ASK CLI) against the deployed skill, which needs the user's Amazon credentials.
- **"progressive response failed: Not Authorized" in `ask` output is expected.** The fake `apiAccessToken` can't call Amazon's API; the answer still comes back.
- **llama.cpp holds one model in RAM** (MODELS_MAX=1), shared with live Alexa and Open WebUI.
  - `up local` copies the live `settings.json`, so dev uses the same model (and keep-warm) and doesn't swap the live one out.
  - Don't click "Test all models" in dev: it loads all 24 models one by one, takes many minutes and unloads the live model.
- **The first `ask` after a model swap is a cold load** and can take 5–8 s or more. Time a second `ask`.
- **Data lives in `.claude/skills/run-alexa-gemini-helper/.data`** (gitignored), not tmpfs. A tmpfs `/data` is wiped by `docker restart`, which made the settings page say "Models not tested yet".
- **Settings are cached in memory.** Editing `.data/settings.json` needs a restart. The page's Save calls the API, which updates both.
- **Gemini on the free key** logs `Google Search grounding refused (429)` and answers without search; that's normal.
  - Gemini `503 high demand` is Google-side and transient. The skill speaks "could not reach Gemini" and shows the `gemini-error` APL screen.
- **The hub shows other skills as "Not responding"** with 404s in the console. That's expected: in dev only one container runs, and the hub fetches `/<slug>/info` from the same host.
- **Pages are served at `http://alexa-dev:3000/...`.** `shot` runs Chromium on the `docker-apps` network. From the host, use `127.0.0.1:3199`; the Traefik basic-auth gates are not in the way.
- **`$D test` runs `test/skill.test.js` explicitly**, not `npm test`'s `test/*.test.js` glob.

## Troubleshooting

- `live local container not running`: the Coolify app is stopped or mid-deploy. Container names are `9xtnlp36sazzjdvbhvd27dyj-*` (local) and `hqywbvzzac9qvyjpregiuylo-*` (gemini).
- The first `shot` is slow: it installs `playwright@1.59.0` into the Docker volume `alexa-dev-pw`, which is reused afterwards.
