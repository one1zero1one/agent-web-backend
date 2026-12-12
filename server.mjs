#!/usr/bin/env node
// Agent <-> browser reactive runtime. Plain Node 20+, no dependencies.
//
//   serve [port] [--open] [--dir <path>]
//       serve <dir>/page.html (fallback: default page.html) + /bridge.js on 127.0.0.1, push
//       state.json & page reloads over SSE (/stream), log POST /event to events.jsonl + stdout
//   wait [afterSeq] [--dir <path>]
//       block until events.jsonl has seq > afterSeq (default: state.json's handled), print
//       matching JSONL line(s), and exit 0
//   ack '<json>' [--dir <path>]
//       atomically merge <json> into state.json, then immediately wait for the next event
//   patch '<json>' [--dir <path>]
//       atomically merge <json> into state.json and print the resulting state
//   pending [--dir <path>]
//       print every event whose seq is past state.json's "handled"
//   stop [--dir <path>]
//       stop the running server recorded in <dir>/server.pid (idempotent)
//
// Files in --dir (default: next to this script):
//   state.json    written only by the agent (via ack / patch); pushed to the page over SSE
//   events.jsonl  appended only by this server, one line per event
//   facts.json    optional, written only by a collector process; pushed as state.facts
//   page.html     optional per-session complementary UI (auto-reloads browser tab on edit)
//   server.pid    written by serve; used by stop
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = ["click", "submit"]; // only these event types may wake the agent
const MAX_BODY = 65536; // 64 KB cap on POST /event payloads

const BRIDGE_JS = `(() => {
  let state = { handled: 0 }, sent = 0, inflight = false, connected = false;
  const listeners = new Set();
  const meta = () => ({ connected, waiting: inflight || sent > (state.handled || 0), sent });
  const emit = () => { const m = meta(); for (const fn of listeners) fn(state, m); };

  const es = new EventSource("/stream");
  es.onmessage = (e) => { try { state = JSON.parse(e.data); } catch {} connected = true; emit(); };
  es.addEventListener("reload", () => location.reload());
  es.onerror = () => { connected = false; emit(); };

  async function send(type, payload) {
    inflight = true; emit();
    try {
      const body = payload === undefined ? { type } : { type, payload };
      const r = await fetch("/event", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.ok) { const d = await r.json(); sent = d.seq; return { ok: true, seq: d.seq }; }
      return { ok: false, status: r.status };
    } catch { return { ok: false }; }
    finally { inflight = false; emit(); }
  }

  window.bridge = {
    onState(fn) { listeners.add(fn); fn(state, meta()); return () => listeners.delete(fn); },
    send,
    click: () => send("click"),
    submit: (payload) => send("submit", payload),
  };
})();
`;

function parseArgs(argv) {
  let dir = process.env.WEB_BACKEND_DIR || HERE;
  let openBrowser = false;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir" && argv[i + 1]) { dir = argv[++i]; }
    else if (argv[i].startsWith("--dir=")) { dir = argv[i].slice(6); }
    else if (argv[i] === "--open") { openBrowser = true; }
    else { positional.push(argv[i]); }
  }
  return { dir: path.resolve(dir), openBrowser, cmd: positional[0], arg: positional[1] };
}

const { dir: DIR, openBrowser, cmd, arg } = parseArgs(process.argv.slice(2));
const STATE = path.join(DIR, "state.json");
const EVENTS = path.join(DIR, "events.jsonl");
const PIDFILE = path.join(DIR, "server.pid");
const FACTS = path.join(DIR, "facts.json");
const CUSTOM_PAGE = path.join(DIR, "page.html");
const DEFAULT_PAGE = path.join(HERE, "page.html");

const ensureDir = () => fs.mkdirSync(DIR, { recursive: true });
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const events = () => {
  if (!fs.existsSync(EVENTS)) return [];
  const out = [];
  for (const line of fs.readFileSync(EVENTS, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* ignore partial line mid-append */ }
  }
  return out;
};

function openUrl(url) {
  const [bin, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : ["xdg-open", [url]];
  const child = spawn(bin, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
}

function cleanupPid() {
  try {
    if (fs.existsSync(PIDFILE) && fs.readFileSync(PIDFILE, "utf8").trim() === String(process.pid)) {
      fs.unlinkSync(PIDFILE);
    }
  } catch {}
}

function serve(port) {
  ensureDir();
  if (DIR !== HERE) fs.copyFileSync(fileURLToPath(import.meta.url), path.join(DIR, "server.mjs"));
  if (!fs.existsSync(EVENTS)) fs.writeFileSync(EVENTS, "");

  const allEvents = events();
  let seq = allEvents.reduce((m, e) => Math.max(m, e.seq), 0);
  let lastGood = readJson(STATE, { handled: 0 });
  let lastSerialized = JSON.stringify(lastGood);
  let origins = [];
  let reloadTimer = null;
  const clients = new Set();

  // facts.json belongs to a collector process, not to the agent. It reaches the page as the
  // "facts" key, so two writers never share one file.
  let lastFacts = null;
  const currentState = () => {
    lastGood = readJson(STATE, lastGood);
    lastFacts = readJson(FACTS, lastFacts);
    return lastFacts ? { ...lastGood, facts: lastFacts } : lastGood;
  };

  const broadcastState = () => {
    const serialized = JSON.stringify(currentState());
    if (serialized === lastSerialized) return;
    lastSerialized = serialized;
    const msg = `data: ${serialized}\n\n`;
    for (const res of clients) res.write(msg);
  };

  const broadcastReload = () => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      for (const res of clients) res.write("event: reload\ndata: {}\n\n");
    }, 80);
  };

  const watcher = fs.watch(DIR, (_, filename) => {
    if (!filename || filename === "state.json" || filename === "facts.json") broadcastState();
    if (filename === "page.html") broadcastReload();
  });
  const keepalive = setInterval(() => {
    for (const res of clients) res.write(": keepalive\n\n");
  }, 15000);

  const reply = (res, code, body, type = "application/json") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };

  const srv = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/") {
      const pagePath = fs.existsSync(CUSTOM_PAGE) ? CUSTOM_PAGE : DEFAULT_PAGE;
      return reply(res, 200, fs.readFileSync(pagePath), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && req.url === "/bridge.js") {
      return reply(res, 200, BRIDGE_JS, "application/javascript; charset=utf-8");
    }
    if (req.method === "GET" && req.url === "/state") {
      return reply(res, 200, JSON.stringify(currentState()));
    }
    if (req.method === "GET" && req.url === "/stream") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        "connection": "keep-alive",
      });
      lastSerialized = JSON.stringify(currentState());
      res.write(`data: ${lastSerialized}\n\n`);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }
    if (req.method !== "POST" || req.url !== "/event") {
      return reply(res, 404, '{"error":"not found"}');
    }
    // Every event wakes the agent as user input, so only this page may send one:
    // browsers set Origin on a POST, and another site's Origin is refused (curl sends none).
    if (req.headers.origin && !origins.includes(req.headers.origin)) {
      return reply(res, 403, '{"error":"cross-origin"}');
    }
    let body = "";
    let tooLarge = false;
    req.on("data", (c) => {
      body += c;
      if (body.length > MAX_BODY) tooLarge = true;
    });
    req.on("end", () => {
      if (tooLarge) return reply(res, 413, '{"error":"payload too large"}');
      let parsed;
      try { parsed = JSON.parse(body); } catch {}
      const type = parsed?.type;
      if (!TYPES.includes(type)) return reply(res, 400, '{"error":"unknown event type"}');
      const record = { type, seq: ++seq, at: new Date().toISOString() };
      if (type === "submit" && parsed.payload !== undefined) record.payload = parsed.payload;
      const line = JSON.stringify(record);
      fs.appendFileSync(EVENTS, line + "\n");
      process.stdout.write(line + "\n");
      reply(res, 200, JSON.stringify({ seq }));
    });
  });

  const shutdown = () => {
    cleanupPid();
    watcher.close();
    clearInterval(keepalive);
    clearTimeout(reloadTimer);
    for (const res of clients) res.end();
    srv.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 200).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  srv.on("close", () => {
    cleanupPid();
    watcher.close();
    clearInterval(keepalive);
    clearTimeout(reloadTimer);
  });

  srv.listen(Number(port) || 0, "127.0.0.1", () => {
    const { port: bound } = srv.address();
    fs.writeFileSync(PIDFILE, `${process.pid}\n`);
    origins = [`http://127.0.0.1:${bound}`, `http://localhost:${bound}`];
    const url = origins[0] + "/";
    const initState = currentState();
    const pendingCount = allEvents.filter((e) => e.seq > (initState.handled || 0)).length;
    console.log(JSON.stringify({ type: "ready", url, port: bound, pid: process.pid, dir: DIR, state: initState, pending: pendingCount }));
    if (openBrowser) openUrl(url);
  });
}

function pending() {
  const handled = readJson(STATE, {}).handled || 0;
  for (const e of events()) if (e.seq > handled) console.log(JSON.stringify(e));
}

function wait(afterArg) {
  ensureDir();
  const after = afterArg !== undefined ? Number(afterArg) : (readJson(STATE, {}).handled || 0);
  if (Number.isNaN(after)) {
    console.error("invalid afterSeq:", afterArg);
    process.exit(2);
  }

  let done = false;
  let watcher = null;
  let timer = null;

  const check = () => {
    if (done) return;
    const fresh = events().filter((e) => e.seq > after);
    if (fresh.length === 0) return;
    done = true;
    if (watcher) watcher.close();
    if (timer) clearInterval(timer);
    for (const e of fresh) process.stdout.write(JSON.stringify(e) + "\n");
    process.exit(0);
  };

  check(); // catch events that arrived before wait started
  watcher = fs.watch(DIR, (_, filename) => {
    if (!filename || filename === "events.jsonl") check();
  });
  timer = setInterval(check, 500); // safety net if OS coalesces or drops an fs.watch event
}

function patch(raw, quiet = false) {
  if (!raw) {
    console.error("usage: server.mjs patch|ack '<json>' [--dir <path>]");
    process.exit(2);
  }
  ensureDir();
  const delta = JSON.parse(raw);
  const next = { ...readJson(STATE, { handled: 0 }), ...delta };
  const tmp = path.join(DIR, `.state.json.tmp.${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(next) + "\n");
  fs.renameSync(tmp, STATE);
  if (!quiet) console.log(JSON.stringify(next));
  return next;
}

function stop() {
  if (!fs.existsSync(PIDFILE)) {
    console.log(JSON.stringify({ stopped: false }));
    return;
  }
  const pid = Number(fs.readFileSync(PIDFILE, "utf8").trim());
  let stopped = false;
  if (pid > 0) {
    try { process.kill(pid, "SIGTERM"); stopped = true; } catch {}
  }
  try { fs.unlinkSync(PIDFILE); } catch {}
  console.log(JSON.stringify({ stopped, pid }));
}

if (cmd === "serve") serve(arg);
else if (cmd === "wait") wait(arg);
else if (cmd === "ack") { const next = patch(arg, true); wait(next.handled || 0); }
else if (cmd === "pending") pending();
else if (cmd === "patch") patch(arg);
else if (cmd === "stop") stop();
else {
  console.error("usage: server.mjs serve [port] [--open] | wait [afterSeq] | ack '<json>' | patch '<json>' | pending | stop [--dir <path>]");
  process.exit(2);
}
