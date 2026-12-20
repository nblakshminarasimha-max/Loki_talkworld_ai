import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import WebSocket from 'ws';
import { loadConfig } from '../server/config.js';
import { startServer } from '../server/index.js';

export async function boot(env = {}, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-'));
  const cfg = loadConfig({ PORT: '0', RATE_CREATE_PER_MIN: '10000', HOST: '127.0.0.1', DATA_DIR: dataDir, ...env });
  const s = await startServer(cfg, { persist: false, log: () => {}, ...opts });
  const base = `http://127.0.0.1:${s.port}`;
  async function api(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await res.json(); } catch { /* not json */ }
    return { status: res.status, body: json, headers: res.headers };
  }
  return { ...s, base, api, dataDir };
}

/** A tiny WebSocket test client that records messages. */
export function wsClient(base, ticketPath) {
  const url = base.replace(/^http/, 'ws') + ticketPath;
  const ws = new WebSocket(url);
  const msgs = [];
  const waiters = [];
  let closed = null;
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    msgs.push(m);
    for (const w of [...waiters]) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const closedP = new Promise((r) => ws.on('close', (code) => { closed = code; r(code); }));
  const c = {
    ws, msgs,
    get closeCode() { return closed; },
    closed: closedP,
    open: new Promise((r, j) => { ws.on('open', r); ws.on('error', j); }),
    send: (o) => ws.send(JSON.stringify(o)),
    waitFor(test, ms = 3000) {
      const hit = msgs.find(test);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { test, resolve };
        waiters.push(w);
        setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); reject(new Error('timeout waiting for message; got ' + JSON.stringify(msgs))); } }, ms);
      });
    },
    close: () => ws.close(),
  };
  return c;
}

export const wsPath = (cred) => `${cred.url}?t=${encodeURIComponent(cred.token)}`;
