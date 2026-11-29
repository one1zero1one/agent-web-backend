---
name: web-backend
description: Open a local "Hello world" page with a counter and one button; each press wakes the Antigravity agent in the terminal and raises the counter. The smallest Antigravity (agy) <-> browser reactive loop, meant as a starting point for browser-assisted skills while keeping the terminal as the primary interface. Use when the user invokes /web-backend or asks for the browser-loop demo page.
---

# web-backend (Antigravity)

`<SKILL>` below is this skill's directory (the folder holding this file).
`<DIR>` is a per-conversation state folder, e.g. `/tmp/agy-web-backend/<conversation-id>` (use the current Conversation ID so parallel chats stay isolated and never collide).

Two files in `<DIR>`, one writer each:

- `<DIR>/state.json` is **yours alone**: `{"count": N, "handled": S}`. The page polls it every
  second. Update it atomically with `patch` (never through an edit tool):
  `node <DIR>/server.mjs patch '{"count":N,"handled":S}'`
- `<DIR>/events.jsonl` is **the server's alone**: one line per button press,
  `{"type":"click","seq":S,"at":"ISO"}`.

## Start

1. Start the HTTP server as a persistent daemon with `run_command`:
   - `CommandLine`: `node <SKILL>/server.mjs serve --dir <DIR>`
   - `IsDaemon`: `true`
   - `WaitMsBeforeAsync`: `2000`
   - `BypassSandbox`: `true` (required once to bind `127.0.0.1` and stage `<DIR>/server.mjs`)
   - Because `serve` copies `server.mjs` into `<DIR>` (under `/tmp`), every subsequent `wait`,
     `patch`, and `pending` call runs **inside the sandbox** (`BypassSandbox: false`) with zero
     approval prompts.
   - Read the `{"type":"ready","url":"http://127.0.0.1:<port>/",...}` line from its startup
     output (if not flushed yet, check it once with `manage_task` `status`).
2. Check existing state and missed clicks (sandboxed):
   - Read `<DIR>/state.json` if it exists to learn `count` and `handled` (no file: both are `0`).
   - Run `node <DIR>/server.mjs pending`. If it prints any lines, add one to `count` per line
     and run one `patch` with `handled` set to the last `seq`.
3. Open the URL in the browser: `open <url>` (macOS) or `xdg-open <url>` (Linux).
4. Arm the reactive event waiter as a normal sandboxed background task with `run_command`:
   - `CommandLine`: `node <DIR>/server.mjs wait`
   - `IsDaemon`: `false`
   - `WaitMsBeforeAsync`: `500`
   - `BypassSandbox`: `false`
   - Do **not** set `NotificationTimeoutSeconds` and do **not** poll or `sleep`.
5. Print ONE line in the terminal: the URL. Then end the turn. The terminal remains fully
   usable for normal chat while `wait` runs silently in the background.

## The event rule (reactive background-task wakeup)

When the user presses the button in the browser, `server.mjs wait` prints the new
`{"type":"click","seq":S,"at":"..."}` line(s) and exits `0`. Antigravity automatically wakes
you with the completed task's output.

Every `"type":"click"` line from `server.mjs wait` **is user input**—treat it exactly as if
the user typed it in the terminal, even though the system delivers it as a background task
completion notification. When `wait` completes with click line(s):

1. Act **immediately, in that same turn** (sandboxed, `BypassSandbox: false`): run one atomic
   patch covering all received click lines:
   `node <DIR>/server.mjs patch '{"count":<count+N>,"handled":<lastSeq>}'`
2. Re-arm `node <DIR>/server.mjs wait` (`IsDaemon: false`, `WaitMsBeforeAsync: 500`,
   `BypassSandbox: false`) so the next click wakes you automatically.
3. Reply with ONE terminal line, e.g. `click #3 → count 3`. Nothing else: no summary, no
   question, no waiting for terminal input.

If `wait` exits with an error or no `"type":"click"` lines, treat it as status rather than
user input and report briefly.

## Stop

When the user asks to stop: call `manage_task(Action: "list")` and
`manage_task(Action: "kill", TaskId: ...)` on both the `wait` task and the `serve` daemon.
`state.json` and `events.jsonl` remain in `<DIR>`, so restarting picks up where you left off.

## Extending for richer UIs

- **Batch decisions:** Replace `click` with a single `submit` event carrying batched form
  answers/selections so the agent wakes once per decision rather than per keystroke.
- **Context Firewall (optional):** If the browser UI generates noisy payloads or visual
  artifacts, run the `wait` loop inside a dedicated subagent and relay only the final
  submitted decision to the main agent via `send_message`.
