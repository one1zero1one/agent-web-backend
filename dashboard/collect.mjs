#!/usr/bin/env node
// Dashboard collector. Plain Node 20+, no dependencies, no model.
//
//   node collect.mjs <DIR> [--once]
//
// Reads <DIR>/dashboard.config.json, collects facts every "every" seconds, and writes
// <DIR>/facts.json (atomic). The server pushes that file to the page as state.facts.
// The agent never writes facts.json. The agent writes <DIR>/heard.json (what a remote
// agent or proxy last said); the collector copies it into the facts.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFile } from "node:child_process";

const DIR = path.resolve(process.argv[2] || ".");
const ONCE = process.argv.includes("--once");
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const run = (bin, args, opts = {}) => new Promise((res) => {
  execFile(bin, args, { timeout: 15000, maxBuffer: 4 << 20, ...opts }, (err, out) => res(err ? null : String(out)));
});

const varint = (n) => { const b = []; n >>>= 0; do { let c = n & 0x7f; n >>>= 7; if (n) c |= 0x80; b.push(c); } while (n); return Buffer.from(b); };
const readVarint = (buf, at) => { let n = 0, shift = 0, i = at; for (;;) { if (i >= buf.length) return null; const c = buf[i++]; n |= (c & 0x7f) << shift; if (!(c & 0x80)) return [n >>> 0, i]; shift += 7; if (shift > 35) return null; } };

// TCP probe. With mc:true it also asks a Minecraft Java server for its player count (the
// public status ping, no login). Resolves { up, online?, max? } and never rejects.
function probe({ host, port, mc }, ms = 2500) {
  return new Promise((resolve) => {
    let out = { up: false }, buf = Buffer.alloc(0), done = false;
    const end = () => { if (!done) { done = true; sock.destroy(); resolve(out); } };
    const sock = net.connect({ host, port });
    sock.setTimeout(ms, end);
    sock.on("error", end);
    sock.on("close", end);
    sock.on("connect", () => {
      out.up = true;
      if (!mc) return end();
      const h = Buffer.from(host, "utf8"), p = Buffer.alloc(2); p.writeUInt16BE(port);
      const hello = Buffer.concat([varint(0), varint(0xffffffff), varint(h.length), h, p, varint(1)]);
      sock.write(Buffer.concat([varint(hello.length), hello, Buffer.from([1, 0])]));
    });
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const len = readVarint(buf, 0); if (!len || buf.length < len[1] + len[0]) return;
      const id = readVarint(buf, len[1]); const sl = id && readVarint(buf, id[1]); if (!sl) return end();
      try { const j = JSON.parse(buf.subarray(sl[1], sl[1] + sl[0]).toString("utf8")); out.online = j.players?.online; out.max = j.players?.max; } catch {}
      end();
    });
  });
}

async function collect(cfg) {
  const facts = { at: new Date().toISOString(), every: cfg.every || 20, machines: {} };
  const ps = (await run("pgrep", ["-fl", "server.mjs (wait|ack)|events.jsonl"])) || "";
  facts.listening = ps.split("\n").some((l) => l.includes(DIR));
  const sessions = readJson2(await run("claude", ["agents", "--json"]));
  if (cfg.repo) {
    const prs = readJson2(await run("gh", ["pr", "list", "--json", "number,title,isDraft"], { cwd: cfg.repo }));
    if (prs) facts.prs = prs.map((p) => ({ n: p.number, title: p.title, draft: p.isDraft }));
    const head = await run("git", ["-C", cfg.repo, "log", "-1", "--format=%h"]);
    if (head) facts.head = head.trim();
  }
  const heard = readJson(path.join(DIR, "heard.json"), {});
  for (const m of cfg.machines || []) {
    const f = { name: m.name, role: m.role };
    if (m.proxy) f.proxy = m.proxy;
    if (heard[m.id]) f.heard = heard[m.id];
    if (m.local && sessions) {
      f.sessions = sessions.filter((s) => !cfg.repo || String(s.cwd || "").startsWith(cfg.repo))
        .map((s) => ({ name: s.name, state: s.state || s.status || "?" }));
    }
    if (m.probes?.length) {
      f.probes = await Promise.all(m.probes.map(async (p) => ({ name: p.name, ...(await probe(p)) })));
    }
    facts.machines[m.id] = f;
  }
  return facts;
}
function readJson2(s) { try { return JSON.parse(s); } catch { return null; } }

async function tick() {
  const cfg = readJson(path.join(DIR, "dashboard.config.json"), null);
  if (!cfg) { console.error("no dashboard.config.json in " + DIR); process.exit(2); }
  let facts;
  try { facts = await collect(cfg); } catch (e) { facts = { at: new Date().toISOString(), error: String(e.message || e) }; }
  const tmp = path.join(DIR, ".facts.json.tmp." + process.pid);
  fs.writeFileSync(tmp, JSON.stringify(facts) + "\n");
  fs.renameSync(tmp, path.join(DIR, "facts.json"));
  return (cfg.every || 20) * 1000;
}

if (ONCE) { await tick(); console.log(fs.readFileSync(path.join(DIR, "facts.json"), "utf8")); }
else {
  fs.writeFileSync(path.join(DIR, "collect.pid"), process.pid + "\n");
  for (;;) { const ms = await tick(); await new Promise((r) => setTimeout(r, ms)); }
}
