# claude-web-backend (`agy` branch)

A zero-dependency reactive runtime between **Antigravity (`agy`)** and the browser—built for
on-demand complementary UIs while keeping the terminal as your primary workspace. Out of the
box it runs the minimal "Hello world" counter demo; mid-conversation, the agent can write any
single-file HTML page to `<DIR>/page.html` and iterate on it live without touching the server.

Adapted for Antigravity from
[one1zero1one/claude-web-backend](https://github.com/one1zero1one/claude-web-backend), which
is the minimal core of [grill-with-ui](https://github.com/jasonku09/grill-with-ui) by
[Jason Ku](https://github.com/jasonku09). All credit for the original design goes there.

## How it works in Antigravity

Claude Code's `Monitor` wakes the agent on every stdout line of a running process.
Antigravity instead wakes the agent automatically whenever a **background task exits**
(reactive wakeup). This branch pairs a persistent daemon with a sandboxed single-call `ack`
waiter plus three tiny runtime primitives for ad-hoc interfaces:

- **Persistent HTTP + SSE daemon (`serve --open`):** Runs once with `IsDaemon: true`
  (`BypassSandbox: true` once to bind `127.0.0.1`, open the browser tab, and stage
  `server.mjs` in `<DIR>`). Emits initial `state` and `pending` count in `ready`, pushes
  `state.json` updates in <10ms over `GET /stream` (SSE), and appends `POST /event` lines to
  `events.jsonl`.
- **Single-call update + wait (`ack` / `wait`):** Runs inside the sandbox (`BypassSandbox:
  false`, zero approval prompts). `ack '<json>'` atomically merges the state patch and
  immediately blocks via `fs.watch` until `events.jsonl` gets a line with `seq > handled`,
  printing the event and exiting `0` to wake the agent—**1 tool call per interaction**.
- **Per-session `<DIR>/page.html` + live reload:** `GET /` serves `<DIR>/page.html` when
  present (falling back to the default `Hello world` `page.html`). Editing `<DIR>/page.html`
  inside the sandbox pushes `event: reload` over SSE so your open tab refreshes automatically
  with no daemon restart.
- **Structured `submit` event:** `POST /event` accepts `click` or `submit` with a JSON
  `payload` (capped at 64 KB, strictly `127.0.0.1` + `Origin`-checked), so any ad-hoc page
  can send batched answers, checklists, sliders, or review picks in one wakeup.
- **Built-in `/bridge.js` helper (~20 lines):** Served directly by `server.mjs` so ad-hoc
  pages load `<script src="/bridge.js"></script>` and use `bridge.onState(...)` and
  `bridge.submit(payload)` without rewriting SSE, reconnect, live-reload, or cursor locking.

### The single-writer contract

| File           | Written by                              | Read by                                      |
| -------------- | --------------------------------------- | -------------------------------------------- |
| `state.json`   | the agent (`ack` / `patch`), nothing else | the page (`GET /stream` & `/state`), `wait` |
| `events.jsonl` | the server (`serve`), nothing else      | the agent (`wait` / `ack` / `pending`)       |
| `page.html`    | the agent (optional override in `<DIR>`)| the server (`GET /`), auto-reloads on edit   |

Neither side ever writes the other's file, so there is nothing to lock or merge.

The server binds to `127.0.0.1` only, rejects cross-origin `POST` requests via `Origin`, caps
event bodies at 64 KB, and accepts only whitelisted event types (`click`, `submit`). Keep all
checks when extending it.

## Files

- `server.mjs`: plain Node 20+, zero dependencies.
  - `serve [port] [--open] [--dir <path>]`: serve `<DIR>/page.html` (or default `page.html`),
    `/bridge.js`, and SSE `/stream` on `127.0.0.1`, optionally open the tab, and log events.
  - `ack '<json>' [--dir <path>]`: atomically merge JSON into `state.json`, then wait for the
    next event (1-call reactive turn).
  - `wait [afterSeq] [--dir <path>]`: block until `events.jsonl` has an event past `afterSeq`
    (defaults to `state.json`'s `handled`), print matching JSONL line(s), and exit `0`.
  - `patch '<json>' [--dir <path>]`: atomically merge JSON into `state.json` without waiting.
  - `pending [--dir <path>]`: print all events past `state.json`'s `handled`.
- `page.html`: default `Hello world` demo page written on top of `/bridge.js`.
- `SKILL.md`: Antigravity skill instructions for both the default demo and on-demand
  complementary UIs.

## Install in Antigravity

Symlink the skill into your Antigravity skills directory:

```sh
ln -s ~/repo/mine/claude-web-backend ~/.gemini/config/skills/web-backend
```

(Or `~/.agents/skills/web-backend` if you share skills across agents.)

Then in any `agy` session:
- Run `/web-backend` for the quick `Hello world` counter loop, or
- Ask *"use `/web-backend` to spin up a complementary UI for \<your task\>"* and iterate live
  in the browser while keeping the terminal as your core workspace.
