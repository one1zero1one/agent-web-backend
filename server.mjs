#!/usr/bin/env node
// Antigravity (agy) <-> browser, smallest form. Plain Node 20+, no dependencies.
//
//   serve [port] [--dir <path>]    serve page.html on 127.0.0.1 (a free port unless given);
//                                  append each POST /event to events.jsonl AND print to stdout
//   wait [afterSeq] [--dir <path>] block until events.jsonl has seq > afterSeq (default: state.json's
//                                  handled), print matching JSONL line(s), and exit 0 (reactive wakeup)
//   pending [--dir <path>]         print every event whose seq is past state.json's "handled"
//   patch <json> [--dir <path>]    atomically merge <json> into state.json and print the new state
//
// Files in --dir (default: next to this script):
//   state.json    written only by the agent (via patch); the page polls it
//   events.jsonl  appended only by this server, one line per event
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TYPES = ["click"]; // the only event types the page may send; anything else is rejected

function parseArgs(argv) {
  let dir = process.env.WEB_BACKEND_DIR || HERE;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir" && argv[i + 1]) { dir = argv[++i]; }
    else if (argv[i].startsWith("--dir=")) { dir = argv[i].slice(6); }
    else { positional.push(argv[i]); }
  }
  return { dir: path.resolve(dir), cmd: positional[0], arg: positional[1] };
}

const { dir: DIR, cmd, arg } = parseArgs(process.argv.slice(2));
const STATE = path.join(DIR, "state.json");
const EVENTS = path.join(DIR, "events.jsonl");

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

function serve(port) {
  ensureDir();
  if (DIR !== HERE) fs.copyFileSync(fileURLToPath(import.meta.url), path.join(DIR, "server.mjs"));
  if (!fs.existsSync(EVENTS)) fs.writeFileSync(EVENTS, "");
  let seq = events().reduce((m, e) => Math.max(m, e.seq), 0);
  let lastGood = readJson(STATE, { count: 0, handled: 0 });
  let origins = [];
  const reply = (res, code, body, type = "application/json") => {
    res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  };

  const srv = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/") {
      return reply(res, 200, fs.readFileSync(path.join(HERE, "page.html")), "text/html; charset=utf-8");
    }
    if (req.method === "GET" && req.url === "/state") {
      return reply(res, 200, JSON.stringify((lastGood = readJson(STATE, lastGood))));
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
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let type;
      try { type = JSON.parse(body).type; } catch {}
      if (!TYPES.includes(type)) return reply(res, 400, '{"error":"unknown event type"}');
      const line = JSON.stringify({ type, seq: ++seq, at: new Date().toISOString() });
      fs.appendFileSync(EVENTS, line + "\n");
      process.stdout.write(line + "\n");
      reply(res, 200, JSON.stringify({ seq }));
    });
  });

  srv.listen(Number(port) || 0, "127.0.0.1", () => {
    const { port: bound } = srv.address();
    origins = [`http://127.0.0.1:${bound}`, `http://localhost:${bound}`];
    console.log(JSON.stringify({ type: "ready", url: origins[0] + "/", port: bound, dir: DIR }));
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

  check(); // catch clicks that arrived before wait started
  watcher = fs.watch(DIR, (_, filename) => {
    if (!filename || filename === "events.jsonl") check();
  });
  timer = setInterval(check, 500); // safety net if OS coalesces or drops an fs.watch event
}

function patch(raw) {
  if (!raw) {
    console.error("usage: server.mjs patch '<json>' [--dir <path>]");
    process.exit(2);
  }
  ensureDir();
  const delta = JSON.parse(raw);
  const next = { ...readJson(STATE, { count: 0, handled: 0 }), ...delta };
  const tmp = path.join(DIR, `.state.json.tmp.${process.pid}`);
  fs.writeFileSync(tmp, JSON.stringify(next) + "\n");
  fs.renameSync(tmp, STATE);
  console.log(JSON.stringify(next));
}

if (cmd === "serve") serve(arg);
else if (cmd === "wait") wait(arg);
else if (cmd === "pending") pending();
else if (cmd === "patch") patch(arg);
else {
  console.error("usage: server.mjs serve [port] | wait [afterSeq] | pending | patch '<json>' [--dir <path>]");
  process.exit(2);
}
