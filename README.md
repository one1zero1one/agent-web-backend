# agent-web-backend

A tiny, zero-dependency reactive runtime between **any terminal coding agent** (Claude Code,
Antigravity, Codex, Gemini CLI, OpenCode, etc.) and the browser—built for on-demand
complementary UIs while keeping the terminal as your primary workspace.

Out of the box it runs a minimal "Hello world" counter loop. Mid-conversation, any agent can
drop a single-file `<DIR>/page.html` into the session folder and iterate on a bespoke browser
interface live over SSE—without modifying or rewriting the server.

Originally adapted from [grill-with-ui](https://github.com/jasonku09/grill-with-ui) by
[Jason Ku](https://github.com/jasonku09), stripped down to the reusable transport core and
generalized across agent harnesses. All credit for the original loop design goes there.

## How it works

One small Node 20+ script (`server.mjs`) supports every agent harness simultaneously:

- **HTTP + SSE server (`serve --open`):** Binds `127.0.0.1` only, opens the browser tab,
  pushes `state.json` updates to the page in <10ms over `GET /stream` (SSE), appends
  `POST /event` lines to `events.jsonl`, **and** echoes each event line to stdout (for
  stdout-streaming monitors like Claude Code's `Monitor`).
- **Blocking wakeup (`wait` & `ack`):** For reactive background-task harnesses (like
  Antigravity) or blocking-shell agents (Codex, Gemini CLI, OpenCode), `wait` blocks via
  `fs.watch` until `events.jsonl` gets a line past `handled`, prints it, and exits `0`.
  `ack '<json>'` merges a state patch and immediately waits for the next event in **1 call**.
- **Per-session `<DIR>/page.html` + live reload:** `GET /` serves `<DIR>/page.html` when
  present (falling back to the default `Hello world` `page.html`). Editing `<DIR>/page.html`
  pushes `event: reload` over SSE so the open tab refreshes automatically with no restart.
- **Structured `submit` event:** `POST /event` accepts `click` or `submit` with a JSON
  `payload` (capped at 64 KB, strictly `127.0.0.1` + `Origin`-checked), so any complementary
  UI can send batched answers, checklists, sliders, or review picks in one wakeup.
- **Built-in `/bridge.js` (~20 lines):** Served directly by `server.mjs` so ad-hoc pages load
  `<script src="/bridge.js"></script>` and call `bridge.onState(...)` and
  `bridge.submit(payload)` without rewriting SSE, reconnect, live-reload, or cursor locking.
- **Sandbox & multi-session isolation (`--dir`):** `serve --dir /tmp/web-backend/<id>` keeps
  per-chat files isolated and stages `<DIR>/server.mjs` inside `/tmp`, so subsequent `wait`,
  `ack`, `patch`, `pending`, and `stop` calls run cleanly inside sandboxes with zero prompts.

### The single-writer contract

| File           | Written by                              | Read by                                      |
| -------------- | --------------------------------------- | -------------------------------------------- |
| `state.json`   | the agent (`ack` / `patch`), nothing else | the page (`GET /stream` & `/state`), `wait` |
| `events.jsonl` | the server (`serve`), nothing else      | the agent (`wait` / `ack` / `pending`)       |
| `page.html`    | the agent (optional override in `<DIR>`)| the server (`GET /`), auto-reloads on edit   |
| `server.pid`   | the server (`serve`)                    | `stop`                                       |

Neither side ever writes the other's file, so there is nothing to lock or merge.

### Harness adapter matrix

| Agent harness                        | How it runs `serve`              | How it reacts to events |
| ------------------------------------ | -------------------------------- | ----------------------- |
| **Claude Code** (Monitor)            | `serve --open --dir <DIR>` in `Monitor` | `patch '<json>'` per stdout line |
| **Antigravity (`agy`)** (reactive tasks) | `serve --open --dir <DIR>` (`IsDaemon: true`) | single-call `ack '<json>'` (`IsDaemon: false`) |
| **Codex / Gemini CLI / generic**     | `serve --open --dir <DIR>` in background | blocking `wait` / `ack '<json>'` |

## Commands (`server.mjs`)

- `serve [port] [--open] [--dir <path>]`: start HTTP + SSE server, stage `<DIR>/server.mjs`,
  record `server.pid`, print `ready` metadata (`url`, `port`, `pid`, `state`, `pending`), and
  optionally open the browser tab.
- `ack '<json>' [--dir <path>]`: atomically merge JSON into `state.json`, then wait for the
  next event (1-call reactive turn).
- `wait [afterSeq] [--dir <path>]`: block until `events.jsonl` has an event past `afterSeq`
  (defaults to `state.json`'s `handled`), print matching JSONL line(s), and exit `0`.
- `patch '<json>' [--dir <path>]`: atomically merge JSON into `state.json` and print the
  resulting state.
- `pending [--dir <path>]`: print all events past `state.json`'s `handled`.
- `stop [--dir <path>]`: stop the running server recorded in `server.pid` (idempotent).

## Install

Symlink into whichever skill directory your agent(s) read:

```sh
# Shared cross-agent skills directory (Codex, OpenCode, Antigravity, etc.)
ln -s ~/repo/mine/agent-web-backend ~/.agents/skills/web-backend

# Antigravity global skills
ln -s ~/repo/mine/agent-web-backend ~/.gemini/config/skills/web-backend

# Claude Code skills
ln -s ~/repo/mine/agent-web-backend ~/.claude/skills/web-backend
```

Then in any session:
- Run `/web-backend` for the quick `Hello world` counter demo, or
- Ask *"use `/web-backend` to build a complementary UI to iterate on \<your topic\>"*—the
  agent writes only `<DIR>/page.html`, pops open the tab, and iterates live while your
  terminal stays the primary workspace.
