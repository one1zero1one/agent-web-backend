---
name: web-backend
description: >-
  Reactive Antigravity (agy) <-> browser runtime for on-demand complementary UIs while keeping
  the terminal as the primary workspace. Works out of the box as the minimal "Hello world"
  counter demo, or spins up any custom single-file HTML interface (<DIR>/page.html + /bridge.js
  + structured submit events + live auto-reload) mid-conversation. Use when the user invokes
  /web-backend or asks to spin up a complementary browser UI to iterate on a topic.
---

# web-backend (Antigravity)

`<SKILL>` below is this skill's directory (the folder holding this file).
`<DIR>` is a per-conversation state folder, e.g. `/tmp/agy-web-backend/<conversation-id>` (use the current Conversation ID so parallel chats stay isolated and never collide).

Files in `<DIR>`, strict single-writer contract:

- `<DIR>/state.json` is **yours alone**: `{"handled": S, ...}`. Pushes live to the page over
  SSE (`/stream`). Update atomically with `ack` (patch + re-arm wait) or `patch` (never edit
  directly).
- `<DIR>/events.jsonl` is **the server's alone**: one JSONL line per browser event,
  `{"type":"click","seq":S,"at":"ISO"}` or
  `{"type":"submit","seq":S,"at":"ISO","payload":{...}}`.
- `<DIR>/page.html` is **optional and yours alone**: if present, `GET /` serves it instead of
  the default `Hello world` demo, and editing it pushes `event: reload` over SSE so the open
  tab refreshes automatically with zero daemon restarts.

## Two Modes

### Mode 1: Default Demo (`/web-backend` with no custom UI request)
Skip creating `<DIR>/page.html`; `serve` uses the built-in `Hello world` counter page
(`{"count": N, "handled": S}` + `click` events).

### Mode 2: On-Demand Complementary UI ("build an interface to iterate on X")
Do **not** modify or copy `server.mjs`. Instead:
1. Write a single-file HTML page to `<DIR>/page.html` (sandboxed via `write_file`). Include
   `<script src="/bridge.js"></script>` and wire:
   - `bridge.onState((state, { connected, waiting }) => { ... })` to render from `state.json`
   - `bridge.submit(payload)` to send batched decisions/forms/selections in one `submit` event
   - Disable submit controls while `!connected || waiting`.
2. Write initial UI data to `<DIR>/state.json` via `patch` (or after `serve` starts).
3. To iterate on the interface mid-conversation, simply edit `<DIR>/page.html` inside the
   sandbox—the browser tab auto-reloads immediately without restarting `serve`.

## Start

1. Start the HTTP + SSE server and open the browser tab in one persistent daemon call
   (`run_command`):
   - `CommandLine`: `node <SKILL>/server.mjs serve --open --dir <DIR>`
   - `IsDaemon`: `true`
   - `WaitMsBeforeAsync`: `2000`
   - `BypassSandbox`: `true` (required once to bind `127.0.0.1`, open the tab, and stage
     `<DIR>/server.mjs`)
   - Read the `{"type":"ready","url":"...","state":{...},"pending":P}` line from its startup
     output (if not flushed yet, check it once with `manage_task` `status`).
   - Because `serve` copies `server.mjs` into `<DIR>` (under `/tmp`), every subsequent `wait`,
     `ack`, `patch`, and `pending` call runs **inside the sandbox** (`BypassSandbox: false`)
     with zero approval prompts.
2. Arm the reactive waiter (sandboxed, `BypassSandbox: false`):
   - If seeding initial state for a custom UI (and `pending` is `0`): run
     `node <DIR>/server.mjs ack '<initial-json-with-handled-0>'` with `IsDaemon: false`,
     `WaitMsBeforeAsync: 500`.
   - If `pending` is `0` and no initial patch is needed: run `node <DIR>/server.mjs wait`
     with `IsDaemon: false`, `WaitMsBeforeAsync: 500`.
   - If `pending > 0`: run `node <DIR>/server.mjs pending` to inspect missed events, apply
     them, and run `node <DIR>/server.mjs ack '<updated-json>'` with `IsDaemon: false`,
     `WaitMsBeforeAsync: 500`.
   - Do **not** set `NotificationTimeoutSeconds` and do **not** poll or `sleep`.
3. Print ONE line in the terminal: the URL. Then end the turn. The terminal remains fully
   usable for normal chat while `wait` / `ack` runs silently in the background.

## The event rule (reactive background-task wakeup)

When the user interacts in the browser, the background `wait` / `ack` task prints the new
`"type":"click"` or `"type":"submit"` JSONL line(s) and exits `0`. Antigravity automatically
wakes you with the completed task's output.

Every `"type":"click"` or `"type":"submit"` line from `server.mjs` **is user input**—treat it
exactly as if the user typed it in the terminal, even though the system delivers it as a
background task completion notification. When event line(s) arrive:

1. Act **immediately, in that same turn** with ONE sandboxed command (`BypassSandbox: false`,
   `IsDaemon: false`, `WaitMsBeforeAsync: 500`):
   `node <DIR>/server.mjs ack '<json-with-handled-lastSeq>'`
   This atomically patches `state.json` (pushing live over SSE) and re-arms the background
   waiter for the next event in one call.
   - For the default counter demo: `{"count":<count+N>,"handled":<lastSeq>}` and reply with
     ONE terminal line (`click #3 → count 3`).
   - For a custom complementary UI: process `payload`, update state via `ack`, and reply with
     a concise terminal log line summarizing what the user submitted and what changed.

If `ack` exits immediately within 500ms with another event line, handle it in the same pattern
before ending the turn. Any exit with an error or no `"click"` / `"submit"` lines is status,
not user input.

## Stop

When the user asks to stop: call `manage_task(Action: "list")` and
`manage_task(Action: "kill", TaskId: ...)` on both the active `wait` / `ack` task and the
`serve` daemon. `state.json`, `events.jsonl`, and `page.html` remain in `<DIR>` for resume.

## Optional Context Firewall

If a complementary UI produces heavy intermediate state or visual payloads, run the `ack` loop
inside a dedicated subagent and relay only the final submitted decision to the main agent via
`send_message`.
