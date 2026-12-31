// Runs the real data Worker over HTTP on this machine, with a fake D1. Used by the tests and the browser suite.
// As a command:  APP_SECRET=... node test/mock-data-server.mjs 3299
// Test-only extra (not part of the Worker): POST /__test/admin {email} makes that account an admin.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../cloudflare/data-worker/worker.js';
import { loadDataConfig } from '../server/config.js';
import { fakeD1 } from './fake-d1.mjs';

export async function startMockData({ appSecret, keyHash, port = 0, db = fakeD1() } = {}) {
  const hash = keyHash || loadDataConfig({ DATA_URL: 'https://x.example' }, { value: appSecret, source: 'env' }).keyHash;
  const calls = [];
  let down = false;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/__test/admin') {
        const { email } = JSON.parse(body);
        db.raw.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(email);
        res.end('{}');
        return;
      }
      if (down) { res.writeHead(502, { 'content-type': 'text/html' }); res.end('<h1>bad gateway</h1>'); return; }
      try { calls.push(JSON.parse(body).op); } catch { calls.push('?'); }
      const out = await worker.fetch(new Request(`http://data.test${req.url}`, {
        method: req.method,
        headers: req.headers,
        ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body }),
      }), { DB: db, DATA_KEY_SHA256: hash });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(await out.text());
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    db,
    calls,
    setDown: (v) => { down = v; },
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.APP_SECRET) throw new Error('set APP_SECRET to the same value as the server');
  const m = await startMockData({ appSecret: process.env.APP_SECRET, port: Number(process.argv[2]) || 3299 });
  console.log(`mock data service on ${m.url}`);
}
