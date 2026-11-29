# claude-web-backend (`agy` branch)

The smallest loop between **Antigravity (`agy`)** and a browser page: a page you click, a
terminal agent that reacts automatically. `web-backend` shows "Hello world", a counter, and
one button. Each press wakes the agent in the terminal without polling; the agent raises the
counter and the page updates immediately over SSE—while the terminal stays your primary
workspace.

Adapted for Antigravity from
[one1zero1one/claude-web-backend](https://github.com/one1zero1one/claude-web-backend), which
is the minimal core of [grill-with-ui](https://github.com/jasonku09/grill-with-ui) by
[Jason Ku](https://github.com/jasonku09). All credit for the original design goes there.

## How it works in Antigravity

Claude Code's `Monitor` wakes the agent on every stdout line of a running process.
Antigravity instead wakes the agent automatically whenever a **background task exits**
(reactive wakeup). This branch splits the process into two tiny roles to match Antigravity's
native primitives:

- **Persistent HTTP + SSE daemon (`serve --open`):** Runs once with `IsDaemon: true`
  (`BypassSandbox: true` once to bind `127.0.0.1`, open the browser tab, and stage
  `server.mjs` in `<DIR>`). Emits initial `state` and `pending` count in its `ready` line,
  pushes `state.json` changes to the browser in <10ms over `GET /stream` (SSE), and appends
  `POST /event` lines to `events.jsonl`.
- **Single-call update + wait (`ack` / `wait`):** Runs inside the sandbox (`BypassSandbox:
  false`, zero approval prompts). `ack '<json>'` atomically merges the state patch and
  immediately blocks via `fs.watch` until `events.jsonl` gets a line with `seq > handled`,
  printing the event and exiting `0` to wake the agent—**1 tool call per click**.
- **Per-session & sandbox isolation (`--dir`):** Stores `state.json`, `events.jsonl`, and a
  staged copy of `server.mjs` in `/tmp/agy-web-backend/<conversation-id>`. Multiple chats run
  concurrently, and only the single initial `serve --open` call needs `BypassSandbox: true`.
- **Replay:** Events carry a monotonic `seq`; `state.json` carries `handled`. Both `pending`
  and `wait`/`ack` catch any clicks with `seq > handled`, so no press is ever dropped.

### The two-file contract

| File           | Written by                             | Read by                                     |
| -------------- | -------------------------------------- | ------------------------------------------- |
| `state.json`   | the agent (`ack`/`patch`), nothing else| the page (`GET /stream` & `/state`), `wait` |
| `events.jsonl` | the server (`serve`), nothing else     | the agent (`wait` / `ack` / `pending`)      |

Neither side ever writes the other's file, so there is nothing to lock or merge.

The server binds to `127.0.0.1` only, rejects cross-origin `POST` requests via `Origin`, and
accepts only whitelisted event types (`click`). Keep both checks when you extend it.

## Files

- `server.mjs`: plain Node 20+, zero dependencies.
  - `serve [port] [--open] [--dir <path>]`: serve `page.html` + SSE `/stream` on `127.0.0.1`,
    optionally open the browser tab, and log events to `events.jsonl`.
  - `ack '<json>' [--dir <path>]`: atomically merge JSON into `state.json`, then wait for the
    next event (1-call reactive turn).
  - `wait [afterSeq] [--dir <path>]`: block until `events.jsonl` has an event past `afterSeq`
    (defaults to `state.json`'s `handled`), print matching JSONL line(s), and exit `0`.
  - `patch '<json>' [--dir <path>]`: atomically merge JSON into `state.json` without waiting.
  - `pending [--dir <path>]`: print all events past `state.json`'s `handled`.
- `page.html`: minimal browser UI receiving live SSE updates from `/stream` and posting
  `/event`.
- `SKILL.md`: Antigravity skill instructions using `run_command` (`IsDaemon` + single-call
  reactive `ack`) and `manage_task`.

## Install in Antigravity

Symlink the skill into your Antigravity skills directory:

```sh
ln -s ~/repo/mine/claude-web-backend ~/.gemini/config/skills/web-backend
```

(Or `~/.agents/skills/web-backend` if you share skills across agents.)

Start an `agy` session and invoke `/web-backend` (or ask to open the browser-loop demo page).

## Extending it into a real skill

Keep the same two-file + reactive `ack` loop and grow each piece as needed:

- **Batch on intent:** Replace bare `click` with a `submit` event carrying structured form
  answers, selections, or review comments so the agent wakes once per decision.
- **Richer state by patch:** Extend `patch`/`ack` to deep-merge or validate schemas so full
  UI state stays out of the agent's context window.
- **Agent status indicator:** Add `state.agent.status` (`working` / `waiting`) so the page
  shows live progress while the agent thinks.
- **Context Firewall for noisy UIs:** Wrap `ack` inside a dedicated subagent when a page
  produces large payloads, and forward only final submitted decisions to the main agent via
  `send_message`.
