# Dashboard

A status page for an agent that directs work on more than one machine. The top row shows the machines. The cards below show the initiatives. Each card has a text box that sends a message to the agent.

Two pages read the same state. `page.html` shows the machines, the cards and the open PRs. `initiatives.html` shows only the initiatives, black on white; copy the one you want to `<DIR>/page.html`.

## Two writers, two files

| File | Writer | Content |
| :--- | :--- | :--- |
| `state.json` | the agent (`patch` / `ack`) | headline, initiatives, threads |
| `facts.json` | `collect.mjs`, no model | machines, probes, sessions, open PRs, listener state |
| `heard.json` | the agent | the last report of each remote agent or proxy |

`server.mjs` sends `facts.json` to the page as `state.facts`. The agent does not write `facts.json`. The collector does not write `state.json`.

## Start

1. Write `<DIR>/dashboard.config.json` (example below).
2. `cp dashboard/page.html <DIR>/page.html`
3. `nohup node server.mjs serve --open --dir <DIR> > <DIR>/ready.log 2>&1 &`
4. `nohup node dashboard/collect.mjs <DIR> > <DIR>/collect.log 2>&1 &`
5. Listen for card messages with `node <DIR>/server.mjs wait` as a background task. It has no time limit. It exits on a message; answer, then start it again with `ack`.

## What the page shows without the agent

- **Listener**: if no `wait`, `ack` or `tail` process reads the events of `<DIR>`, the page says that the agent does not listen.
- **Age of the facts**: if the collector stops, the page says that the facts are old, and the machine row fades.
- **Probes**: a TCP check for each configured port. With `"mc": true` the probe also reads the player count of a Minecraft Java server (status ping, no login).
- **Sessions**: `claude agents --json`, filtered by `repo`.
- **PRs**: `gh pr list` in `repo`.

## Config

```json
{
  "every": 20,
  "repo": "/path/to/repo",
  "machines": [
    { "id": "laptop", "name": "Laptop", "role": "director", "local": true },
    { "id": "server", "name": "Server", "role": "game servers", "proxy": "name-of-the-proxy-session",
      "probes": [{ "name": "game", "host": "192.0.2.10", "port": 25565, "mc": true }] }
  ]
}
```

A card tag `runs on: <machine name>` gives the card the colour of that machine.

## Stop

`kill $(cat <DIR>/collect.pid)`, then `node <DIR>/server.mjs stop`.
