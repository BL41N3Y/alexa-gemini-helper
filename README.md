# Gemini Assistant: a self-hosted Alexa skill for Google Gemini

An Alexa custom skill that sends your question to Google Gemini and reads the
answer back, with the text shown on Echo Show screens. It runs as a small
Node.js web service on your own server (no AWS Lambda, no Alexa-hosted code;
Amazon stopped creating new Alexa-hosted skills on 8 December 2026).

    "Alexa, ask Gemini Assistant what's a good dinner with chicken and rice?"
    "Alexa, ask Gemini Assistant to explain how tides work."
    "Alexa, open Gemini Assistant"  →  then just keep talking; say "stop" when done.

(The invocation name is "gemini assistant": the console refuses one-word names.)

Follow-up questions work while the session is open (it keeps the last few turns).

## How it works

- `POST /alexa`: Alexa requests. The ASK SDK Express adapter checks Amazon's
  request signature and timestamp, and the skill rejects any other skill id.
- Alexa's free-text slot (`AMAZON.SearchQuery`) needs a leading word, which
  Alexa drops from the slot value, so there is one intent per common leading
  word (`what`, `how`, `tell`, `is`, …) and the code puts the word back.
  `scripts/build-model.js` generates the interaction model from `src/carriers.js`.
- Gemini is called through the REST `generateContent` API, with Google Search
  grounding on by default for current information.
- Alexa waits about 8 seconds. If Gemini is slow the skill says "One moment"
  (progressive response) and gives up at `GEMINI_TIMEOUT_MS`.

## Two skills, one codebase

`PROVIDER` picks the backend, so the same image runs two Alexa skills:

| | Gemini Assistant | Local Assistant |
|---|---|---|
| `PROVIDER` | `gemini` (default) | `llama` |
| Answers from | Google Gemini API | llama.cpp server (OpenAI-compatible, router mode) |
| Invocation | "gemini assistant" | "local assistant" |
| Skill package | `skill-package/` | `skill-package-local/` |
| Extra env | `GEMINI_API_KEY_FREE`, `GEMINI_API_KEY_PAID` | `LLAMA_URL`, `LLAMA_API_KEY`, `MODEL` |

In llama mode the settings page lists the server's models, can test every
model in turn (cold-load time, warm answer time, tokens/s; this unloads the
model other apps are using), and can keep the chosen model loaded.

## Several skills on one hostname

Each deployment serves everything under `/<slug>/` (`SKILL_SLUG`, default
`gemini` or `local` from `PROVIDER`): `/<slug>/alexa` (the Alexa endpoint),
`/<slug>/settings/` (settings page), `/<slug>/info`, `/<slug>/icon.png` and
`/<slug>/health`. The reverse proxy routes each path prefix to its own
container (prefix stripping off). `/settings/` is a hub listing the skills
named in `ALEXA_SKILLS` (comma-separated slugs), served by whichever container
owns the bare hostname. Page icons live in `src/public/icons/<slug>.png`.

To add a skill: pick a slug, add `src/public/icons/<slug>.png`, deploy another
container with `SKILL_SLUG`, give it the route `https://<host>/<slug>`, add the
slug to `ALEXA_SKILLS`, gate `/<slug>/settings`, and set the skill's endpoint
to `https://<host>/<slug>/alexa`.

## Echo Show screens

On devices with a screen (APL), `src/screen.js` renders a branded screen per
skill: the skill's icon and name, the question, the answer (auto-scrolling for
long answers), and a footer naming the model and whether it searched the web.
Opening the skill shows a welcome screen with example questions you can tap.
Round (Echo Spot), 5-inch and large screens get their own sizes. Devices
without a screen get no card noise beyond the usual answer card.

## Web search

Gemini uses Google Search grounding (works with a billed key). Local Assistant
can search through a SearXNG instance (`SEARX_URL`): `off`, `auto` (only for
questions about current things) or `always`, chosen on the settings page.

## Configuration (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY_FREE` / `GEMINI_API_KEY_PAID` | free required | Google AI Studio keys; the settings page picks which one (free by default) |
| `ALEXA_SKILL_ID` | (required) | `amzn1.ask.skill.…` id of your skill |
| `GEMINI_MODEL` | `gemini-flash-latest` | Any Gemini model id |
| `GEMINI_GROUNDING` | `true` | Google Search grounding |
| `GEMINI_THINKING_BUDGET` | `0` | Thinking tokens (empty = model default) |
| `GEMINI_MAX_TOKENS` | `400` | Max output tokens |
| `GEMINI_TIMEOUT_MS` | `6500` | Give up after this long |
| `SYSTEM_PROMPT` / `USER_CONTEXT` | voice-friendly prompt | Override / extend the instructions |
| `MAX_HISTORY_TURNS` | `4` | Follow-up memory |
| `KEEP_SESSION_OPEN` | `true` | Listen for a follow-up after answering |
| `TZ` | `Australia/Brisbane` | Used for the current date/time given to Gemini |

## Skill setup (Alexa developer console)

1. Create skill → name "Gemini Assistant", type **Custom**, hosting **Provision
   your own**, template **Start from scratch**, locale matching your Echo.
2. **Build → Interaction Model → JSON Editor**: paste
   `skill-package/interactionModels/custom/<locale>.json`, **Save**, **Build skill**.
3. **Build → Endpoint**: HTTPS, default region `https://<your host>/alexa`,
   SSL option "My development endpoint has a certificate from a trusted
   certificate authority". Save.
4. **Build → Interfaces**: turn on **Alexa Presentation Language** (for the screen).
5. Copy the skill id (top of the Endpoint page) into `ALEXA_SKILL_ID`.
6. **Test** tab: set testing to **Development**. The skill now works on every
   Echo signed in to the same Amazon account; no certification needed.

## Skill package

`skill-package/` holds the full skill: `skill.json` (endpoint, APL interface,
store listing; no permissions are requested), the interaction models, and
`assets/icon-108.png` + `assets/icon-512.png` (not committed; supply your own).
Import it with the ASK CLI: `ask smapi create-upload-url`, PUT the zipped
folder contents to that URL, then `ask smapi import-skill-package -s <skill id>
--location <url>`. The endpoint's certificate type is `Wildcard` because the
host is served behind a `*.example.com` certificate.

## Development

    npm install
    npm test
    npm run model -- "gemini assistant"    # regenerate the interaction model
    ALEXA_SKILL_ID=… GEMINI_API_KEY=… npm start
