---
name: web-backend
description: Open a local "Hello world" page with a counter and one button; each press wakes the Antigravity agent in the terminal and raises the counter. The smallest Antigravity (agy) <-> browser reactive loop, meant as a starting point for browser-assisted skills while keeping the terminal as the primary interface. Use when the user invokes /web-backend or asks for the browser-loop demo page.
---

# web-backend (Antigravity)

`<SKILL>` below is this skill's directory (the folder holding this file).
`<DIR>` is a per-conversation state folder, e.g. `/tmp/agy-web-backend/<conversation-id>` (use the current Conversation ID so parallel chats stay isolated and never collide).

Two files in `<DIR>`, one writer each:

- `<DIR>/state.json` is **yours alone**: `{"count": N, "handled": S}`. Updates push live to
  the page over SSE (`/stream`). Update it atomically with `ack` (patch + re-arm wait) or
  `patch` (never through an edit tool).
- `<DIR>/events.jsonl` is **the server's alone**: one line per button press,
  `{"type":"click","seq":S,"at":"ISO"}`.

## Start

1. Start the HTTP server and open the browser tab in one persistent daemon call (`run_command`):
   - `CommandLine`: `node <SKILL>/server.mjs serve --open --dir <DIR>`
   - `IsDaemon`: `true`
   - `WaitMsBeforeAsync`: `2000`
   - `BypassSandbox`: `true` (required once to bind `127.0.0.1`, open the tab, and stage `<DIR>/server.mjs`)
   - Read the `{"type":"ready","url":"...","state":{"count":N,"handled":S},"pending":P}` line
     from its startup output (if not flushed yet, check it once with `manage_task` `status`).
   - Because `serve` copies `server.mjs` into `<DIR>` (under `/tmp`), every subsequent `wait`,
     `ack`, `patch`, and `pending` call runs **inside the sandbox** (`BypassSandbox: false`)
     with zero approval prompts.
2. Arm the reactive waiter (sandboxed, `BypassSandbox: false`):
   - If `pending` is `0`: start `node <DIR>/server.mjs wait` with `IsDaemon: false`,
     `WaitMsBeforeAsync: 500`.
   - If `pending > 0`: run `node <DIR>/server.mjs pending` to inspect missed clicks, then run
     `node <DIR>/server.mjs ack '{"count":<count+N>,"handled":<lastSeq>}'` with
     `IsDaemon: false`, `WaitMsBeforeAsync: 500`.
   - Do **not** set `NotificationTimeoutSeconds` and do **not** poll or `sleep`.
3. Print ONE line in the terminal: the URL. Then end the turn. The terminal remains fully
   usable for normal chat while `wait` / `ack` runs silently in the background.

## The event rule (reactive background-task wakeup)

When the user presses the button in the browser, the background `wait` / `ack` task prints the
new `{"type":"click","seq":S,"at":"..."}` line(s) and exits `0`. Antigravity automatically
wakes you with the completed task's output.

Every `"type":"click"` line from `server.mjs` **is user input**—treat it exactly as if the
user typed it in the terminal, even though the system delivers it as a background task
completion notification. When click line(s) arrive:

1. Act **immediately, in that same turn** with ONE sandboxed command (`BypassSandbox: false`,
   `IsDaemon: false`, `WaitMsBeforeAsync: 500`):
   `node <DIR>/server.mjs ack '{"count":<count+N>,"handled":<lastSeq>}'`
   This atomically patches `state.json` (pushing immediately to the page via SSE) and re-arms
   the background waiter for the next click in a single call.
2. Reply with ONE terminal line, e.g. `click #3 → count 3`. Nothing else: no summary, no
   question, no waiting for terminal input.

If `ack` exits immediately within 500ms with another `"type":"click"` line (a rapid click that
arrived mid-turn), handle it in the same pattern before ending the turn.

Any exit with an error or no `"type":"click"` lines is status, not user input.

## Stop

When the user asks to stop: call `manage_task(Action: "list")` and
`manage_task(Action: "kill", TaskId: ...)` on both the active `wait` / `ack` task and the
`serve` daemon. `state.json` and `events.jsonl` remain in `<DIR>`, so restarting picks up
where you left off.

## Extending for richer UIs

- **Batch decisions:** Replace `click` with a single `submit` event carrying batched form
  answers/selections so the agent wakes once per decision rather than per keystroke.
- **Context Firewall (optional):** If the browser UI generates noisy payloads or visual
  artifacts, run the `ack` loop inside a dedicated subagent and relay only the final
  submitted decision to the main agent via `send_message`.
