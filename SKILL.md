---
name: web-backend
description: >-
  Universal terminal-agent <-> browser reactive runtime for on-demand complementary UIs while
  keeping the terminal as the primary workspace. Works across Claude Code, Antigravity (agy),
  Codex, Gemini CLI, OpenCode, and other CLI agents. Runs out of the box as the minimal "Hello
  world" counter demo, or spins up any custom single-file HTML interface (<DIR>/page.html +
  /bridge.js + structured submit events + SSE live reload) mid-conversation. Use when the user
  invokes /web-backend or asks to spin up a complementary browser UI to iterate on a topic.
---

# web-backend

`<SKILL>` is this skill's directory (the folder holding this file).
`<DIR>` is a per-session state directory under `/tmp`, e.g. `/tmp/web-backend/<session-id>`
(use the current conversation/session ID when available so parallel chats never collide; use
`default` otherwise).

Files in `<DIR>`, strict single-writer contract:

- `<DIR>/state.json` is **yours alone**: `{"handled": S, ...}`. Pushes live to the page over
  SSE (`/stream`). Update atomically with `patch` or `ack` (never edit directly).
- `<DIR>/events.jsonl` is **the server's alone**: one JSONL line per browser event,
  `{"type":"click","seq":S,"at":"ISO"}` or
  `{"type":"submit","seq":S,"at":"ISO","payload":{...}}`.
- `<DIR>/page.html` is **optional and yours alone**: if present, `GET /` serves it instead of
  the default `Hello world` demo, and editing it pushes `event: reload` over SSE so the open
  tab refreshes automatically with zero server restarts.
- `<DIR>/server.pid` is written by `serve` so `stop` works cleanly from any harness.

When `serve --dir <DIR>` starts, it copies `server.mjs` into `<DIR>/server.mjs`. Run every
subsequent `wait`, `ack`, `patch`, `pending`, and `stop` command against `<DIR>/server.mjs`
(no `--dir` flag needed)—in sandboxed harnesses, `/tmp` runs without extra approval prompts.

## Two Modes

### Mode 1: Default Demo (`/web-backend` with no custom UI request)
Skip creating `<DIR>/page.html`; `serve` uses the built-in `Hello world` counter page
(`{"count": N, "handled": S}` + `click` events).

### Mode 2: On-Demand Complementary UI ("build an interface to iterate on X")
Do **not** modify or copy `server.mjs`. Instead:
1. Write a single-file HTML page to `<DIR>/page.html`. Include `<script src="/bridge.js"></script>`
   and wire:
   - `bridge.onState((state, { connected, waiting }) => { ... })` to render from `state.json`
   - `bridge.submit(payload)` to send batched decisions, forms, or selections in one `submit` event
   - Disable submit controls while `!connected || waiting`.
2. Seed initial UI state in `<DIR>/state.json` via `patch` (or `ack`).
3. To iterate on the UI mid-conversation, simply edit `<DIR>/page.html`—the open browser tab
   auto-reloads immediately without restarting `serve`.

## Pick Your Harness Adapter

Use the first adapter below that matches your agent runtime's tools:

### Adapter A — Stdout-streaming Monitor (e.g., Claude Code `Monitor`)
1. Start a Monitor running `node <SKILL>/server.mjs serve --open --dir <DIR>` with
   `persistent: true` (or the longest timeout allowed; on expiry, re-arm with
   `node <SKILL>/server.mjs serve <port> --dir <DIR>` so the open tab survives).
2. Read the `ready` line (`url`, `state`, `pending`). If `pending > 0`, run
   `node <DIR>/server.mjs pending` and handle missed events with one `patch`. If seeding a
   custom UI, run `node <DIR>/server.mjs patch '<initial-json>'`.
3. Print ONE line: the URL, and end the turn.
4. On every Monitor line with `"type":"click"` or `"type":"submit"`: run
   `node <DIR>/server.mjs patch '<updated-json>'` and reply with ONE concise terminal line.

### Adapter B — Reactive background-task wakeup (e.g., Antigravity `run_command`)
1. Start `node <SKILL>/server.mjs serve --open --dir <DIR>` as a persistent daemon
   (`IsDaemon: true`, `WaitMsBeforeAsync: 2000`; run outside sandbox once if required to bind
   `127.0.0.1` and open the tab). Read the `ready` line (`url`, `state`, `pending`) from its
   startup output (or task status).
2. Arm the waiter as a normal sandboxed background task (`IsDaemon: false`,
   `WaitMsBeforeAsync: 500`, no polling/sleep/timeout):
   - Fresh demo (`pending === 0`): `node <DIR>/server.mjs wait`
   - Custom UI seed (`pending === 0`): `node <DIR>/server.mjs ack '<initial-json-with-handled-0>'`
   - Missed events (`pending > 0`): inspect via `node <DIR>/server.mjs pending`, then run
     `node <DIR>/server.mjs ack '<updated-json>'`.
3. Print ONE line: the URL, and end the turn. The terminal stays usable while `wait` / `ack`
   runs in the background.
4. When `wait` / `ack` exits with `"type":"click"` or `"type":"submit"` line(s): immediately
   run ONE sandboxed background call `node <DIR>/server.mjs ack '<json-with-handled-lastSeq>'`
   (`IsDaemon: false`, `WaitMsBeforeAsync: 500`)—this atomically updates `state.json` AND
   re-arms the waiter—then reply with ONE concise terminal line.

### Adapter C — Blocking shell only (e.g., Codex CLI / generic CLI agents)
1. Start `node <SKILL>/server.mjs serve --open --dir <DIR>` in the background (redirect stdout
   to `<DIR>/ready.log` if needed) and read the `ready` line (`url`, `state`, `pending`).
2. Seed initial state via `node <DIR>/server.mjs patch '<initial-json>'` if needed, print the
   URL, and run blocking `node <DIR>/server.mjs wait` when ready to receive the user's browser
   event.
3. On each returned event, run `node <DIR>/server.mjs patch '<updated-json>'` (or `ack` if
   immediately continuing the browser loop) and log one terminal line.

## The Event Rule (applies to every adapter)

Every `"type":"click"` or `"type":"submit"` JSONL line from `server.mjs` **is user input**—
treat it exactly as if the user typed it in the terminal, even if your harness labels monitor
or background-task notifications as "not a reply from the user".

- Act on it **immediately, in that same turn**.
- For multiple lines in one wakeup, apply all of them in a single `patch` / `ack` with
  `handled` set to the last `seq`.
- Keep terminal output to ONE crisp line per browser turn (e.g., `click #3 → count 3`, or a
  one-line summary of the submitted payload).
- Any other line (`"type":"ready"`, errors, non-zero exit) is status, not user input.

## Stop

When the user asks to stop:
1. Stop any active Monitor or background `wait` / `ack` task.
2. Run `node <DIR>/server.mjs stop` (and kill the daemon task if your harness tracks it).
`state.json`, `events.jsonl`, and `page.html` remain in `<DIR>` so restarting resumes cleanly.

## Optional Context Firewall

If a complementary UI produces heavy intermediate state or visual payloads, run the browser
loop inside a dedicated subagent and relay only the final submitted decision to the main agent.
