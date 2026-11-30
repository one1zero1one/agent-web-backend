# agent-web-backend

Minimal, zero-dependency bridge between **any terminal coding agent** and a local browser
page. Keep the terminal as your main workspace and pop up complementary browser UIs on demand
whenever visual interaction beats text.

Runs out of the box as a "Hello world" counter demo, or lets any agent drop a single-file
`<DIR>/page.html` into the session folder and iterate on it live over SSE—without touching the
server.

Built on the loop design from [grill-with-ui](https://github.com/jasonku09/grill-with-ui) by
[Jason Ku](https://github.com/jasonku09).

## Install

Clone the repo, then symlink into your agent's skills directory:

```sh
git clone https://github.com/one1zero1one/agent-web-backend ~/repo/mine/agent-web-backend
```

```sh
# Antigravity (agy)
ln -s ~/repo/mine/agent-web-backend ~/.gemini/config/skills/web-backend

# Claude Code
ln -s ~/repo/mine/agent-web-backend ~/.claude/skills/web-backend

# pi (pi-coding-agent)
ln -s ~/repo/mine/agent-web-backend ~/.pi/agent/skills/web-backend

# Or once in the cross-agent standard dir (read by agy, pi, Codex, OpenCode, etc.)
ln -s ~/repo/mine/agent-web-backend ~/.agents/skills/web-backend
```

### Use

- **Demo:** Run `/web-backend` (or `/skill:web-backend` in `pi`).
- **On-demand UI:** Ask *"use `/web-backend` to spin up an interface to iterate on \<topic\>"*.
  The agent writes `<DIR>/page.html` using `/bridge.js`, opens the tab, and updates live as
  you submit.

## How it works

One plain Node 20+ script (`server.mjs`) serves every harness:

- **HTTP + SSE (`serve --open`):** Binds `127.0.0.1` only, opens the tab, pushes `state.json`
  updates over `GET /stream` (<10ms), logs `POST /event` to `events.jsonl`, and echoes events
  to stdout.
- **Per-session custom UI (`<DIR>/page.html`):** Overrides the default page; editing it pushes
  `event: reload` over SSE so the open tab refreshes with no restart.
- **Structured events + `/bridge.js`:** Pages load `<script src="/bridge.js"></script>` and
  call `bridge.onState(...)` / `bridge.submit(payload)` (`click` and `submit` only, 64 KB cap,
  strict `Origin` check).
- **Isolated & sandbox-friendly (`--dir`):** Keeps per-chat files in `/tmp/web-backend/<id>`
  and stages `<DIR>/server.mjs` there so `wait`/`ack`/`patch`/`stop` run inside sandboxes
  with zero extra prompts.

### Single-writer files (in `<DIR>`)

| File           | Written by                | Read by                              |
| -------------- | ------------------------- | ------------------------------------ |
| `state.json`   | agent (`ack` / `patch`)   | page (`/stream`, `/state`), `wait`   |
| `events.jsonl` | server (`serve`)          | agent (`wait` / `ack` / `pending`)   |
| `page.html`    | agent (optional override) | server (`/`), auto-reloads on edit   |
| `server.pid`   | server (`serve`)          | `stop`                               |

### Harness adapters (handled in `SKILL.md`)

| Agent                   | Runs `serve`                            | Reacts to events                     |
| ----------------------- | --------------------------------------- | ------------------------------------ |
| **Claude Code**         | `serve --open --dir <DIR>` in `Monitor` | `patch '<json>'` per stdout line     |
| **Antigravity (`agy`)** | `serve --open --dir <DIR>` daemon       | 1-call `ack '<json>'` background task|
| **pi / Codex / others** | `serve --open --dir <DIR>` in background| blocking `wait` / `ack '<json>'`     |

## Commands

```sh
node server.mjs serve [port] [--open] [--dir <path>]  # start HTTP + SSE server
node server.mjs ack '<json>' [--dir <path>]           # patch state.json, then wait for next event
node server.mjs wait [afterSeq] [--dir <path>]        # block until next event past handled
node server.mjs patch '<json>' [--dir <path>]         # atomically merge JSON into state.json
node server.mjs pending [--dir <path>]                # print unhandled events
node server.mjs stop [--dir <path>]                   # stop server via server.pid (idempotent)
```
