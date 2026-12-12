// A stand-in for a translation service, used only by test/e2e_translate.py.
// POST /translate (LibreTranslate shape) answers "[<target>] <text>" and remembers what it was asked.
// GET /_state shows how many requests and which texts it saw; GET /_mode?m=quota makes it answer 429.
import http from 'node:http';

const port = Number(process.argv[2] || 3199);
const seen = [];
let mode = 'ok';

const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/_state') return json(res, 200, { count: seen.length, seen, mode });
  if (url.pathname === '/_mode') { mode = url.searchParams.get('m') || 'ok'; return json(res, 200, { mode }); }
  if (url.pathname === '/translate' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let j = {};
      try { j = JSON.parse(body); } catch { /* ignore */ }
      seen.push(String(j.q || ''));
      if (mode === 'quota') return json(res, 429, { error: 'Slowdown' });
      json(res, 200, { translatedText: `[${j.target}] ${j.q}` });
    });
    return;
  }
  json(res, 404, { error: 'no' });
}).listen(port, '127.0.0.1', () => console.log('mock translator on', port));
