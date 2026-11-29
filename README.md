# claude-web-backend (`agy` branch)

The smallest loop between **Antigravity (`agy`)** and a browser page: a page you click, a
terminal agent that reacts automatically. `web-backend` shows "Hello world", a counter, and
one button. Each press wakes the agent in the terminal without polling; the agent raises the
counter and the page shows it—while the terminal stays your primary workspace.

Adapted for Antigravity from
[one1zero1one/claude-web-backend](https://github.com/one1zero1one/claude-web-backend), which
is the minimal core of [grill-with-ui](https://github.com/jasonku09/grill-with-ui) by
[Jason Ku](https://github.com/jasonku09). All credit for the original design goes there.

## How it works in Antigravity

Claude Code's `Monitor` wakes the agent on every stdout line of a running process.
Antigravity instead wakes the agent automatically whenever a **background task exits**
(reactive wakeup). This branch splits the process into two tiny roles to match Antigravity's
native primitives:

- **Persistent HTTP daemon (`serve`):** Runs with `IsDaemon: true` (`BypassSandbox: true` once
  to bind `127.0.0.1`). Keeps the browser tab alive across turns, serves `GET /state`, and
  appends `POST /event` lines to `events.jsonl`.
- **Blocking event waiter (`wait`):** Runs as a normal background task (`IsDaemon: false`).
  Watches `events.jsonl` via `fs.watch`, immediately prints any event with `seq > handled`,
  and exits `0`—triggering Antigravity's reactive wakeup with zero polling.
- **Atomic state update (`patch`):** Merges a JSON delta into `state.json` via temp file +
  rename. The page polls `/state` every second and re-renders.
- **Per-session & sandbox isolation (`--dir`):** Stores `state.json`, `events.jsonl`, and a
  staged copy of `server.mjs` in `/tmp/agy-web-backend/<conversation-id>`. Multiple chats run
  concurrently, and only the one-time `serve` daemon needs `BypassSandbox: true`—every
  subsequent `wait`, `patch`, and `pending` call runs inside the sandbox with zero prompts.
- **Replay:** Events carry a monotonic `seq`; `state.json` carries `handled`. On startup or
  between `wait` calls, both `pending` and `wait` catch any clicks with `seq > handled`, so
  no press is ever dropped.

### The two-file contract

| File           | Written by                        | Read by                                     |
| -------------- | --------------------------------- | ------------------------------------------- |
| `state.json`   | the agent (`patch`), nothing else | the page (`GET /state`), `wait` / `pending` |
| `events.jsonl` | the server (`serve`), nothing else| the agent (`wait` / `pending`)              |

Neither side ever writes the other's file, so there is nothing to lock or merge.

The server binds to `127.0.0.1` only, rejects cross-origin `POST` requests via `Origin`, and
accepts only whitelisted event types (`click`). Keep both checks when you extend it.

## Files

- `server.mjs`: plain Node 20+, zero dependencies.
  - `serve [port] [--dir <path>]`: serve `page.html` on `127.0.0.1` and log events to
    `events.jsonl`.
  - `wait [afterSeq] [--dir <path>]`: block until `events.jsonl` has an event past `afterSeq`
    (defaults to `state.json`'s `handled`), print matching JSONL line(s), and exit `0`.
  - `pending [--dir <path>]`: print all events past `state.json`'s `handled`.
  - `patch '<json>' [--dir <path>]`: atomically merge JSON into `state.json`.
- `page.html`: minimal browser UI polling `/state` and posting `/event`.
- `SKILL.md`: Antigravity skill instructions using `run_command` (`IsDaemon` + reactive
  `wait`) and `manage_task`.

## Install in Antigravity

Symlink the skill into your Antigravity skills directory:

```sh
ln -s ~/repo/mine/claude-web-backend ~/.gemini/config/skills/web-backend
```

(Or `~/.agents/skills/web-backend` if you share skills across agents.)

Start an `agy` session and invoke `/web-backend` (or ask to open the browser-loop demo page).

## Extending it into a real skill

Keep the same two-file + reactive `wait` loop and grow each piece as needed:

- **Batch on intent:** Replace bare `click` with a `submit` event carrying structured form
  answers, selections, or review comments so the agent wakes once per decision.
- **Richer state by patch:** Extend `patch` to deep-merge or validate schemas so full UI state
  stays out of the agent's context window.
- **Agent status indicator:** Add `state.agent.status` (`working` / `waiting`) so the page
  shows live progress while the agent thinks.
- **Context Firewall for noisy UIs:** Wrap `wait` + `patch` inside a dedicated subagent when a
  page produces large payloads, and forward only final submitted decisions to the main agent
  via `send_message`.
