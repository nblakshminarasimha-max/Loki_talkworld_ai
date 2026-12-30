// Starts the real `node server/index.js` (the way the host does) and reads what it prints.
// The first lines after a deploy must tell the owner what is switched on and whether the translation key works,
// without ever printing a key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import relayWorker from '../cloudflare/translate-relay/worker.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIGNING_SECRET = 'startup-test-signing-secret-' + 'a1b2c3d4'.repeat(4); // fake
const LIBRE_KEY = 'libre-test-key-' + 'Z8y7X6w5'.repeat(3); // fake

/** Runs the server like the host does and collects its output until `done(jsonLines)` says enough. Stops only the process it started. */
async function run(env, done, ms = 15000) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-start-'));
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, PORT: '0', HOST: '127.0.0.1', DATA_DIR: dataDir, MEDIA_MODE: 'direct', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  child.stdout.on('data', (d) => { text += d; });
  child.stderr.on('data', (d) => { text += d; });
  const exited = new Promise((r) => child.once('exit', r));
  const jsonLines = () => text.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((o) => o && typeof o === 'object');
  try {
    const started = Date.now();
    while (!done(jsonLines())) {
      if (Date.now() - started > ms) throw new Error('timed out waiting for the log lines. Output so far:\n' + text);
      await new Promise((r) => setTimeout(r, 40));
    }
    return { lines: jsonLines(), text };
  } finally {
    child.kill('SIGTERM');
    const hardStop = setTimeout(() => child.kill('SIGKILL'), 3000);
    await exited;
    clearTimeout(hardStop);
  }
}

/** A LibreTranslate-shaped stand-in: 'ok' translates, anything else refuses the key and repeats it back, like a careless service. */
async function libre(mode) {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let key = '';
      try { key = JSON.parse(raw).api_key || ''; } catch { /* not json */ }
      res.writeHead(mode === 'ok' ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(mode === 'ok' ? { translatedText: 'namaste' } : { error: `Invalid API key ${key}` }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }) };
}

/**
 * A Cloudflare-shaped stand-in. With `relay` it is the real relay Worker (so Telugu works); without it it behaves like
 * Cloudflare's own m2m100 model, which refuses Telugu with an HTTP 400.
 */
async function cloudflareLike({ relay }) {
  const ai = {
    run: async (model, input) => {
      if (model.includes('indictrans')) return { translations: input.text.map((t) => `తె ${t}`) };
      if (input.messages) return { choices: [{ message: { content: 'Hello' }, finish_reason: 'stop' }] }; // a chat model (Telugu to English)
      return { translated_text: `[${input.target_lang}] ${input.text}` };
    },
  };
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks);
      if (relay) {
        const out = await relay.fetch(new Request('http://relay.test' + req.url, { method: req.method, headers: { authorization: req.headers.authorization || '' }, body: raw }), { AI: ai, RELAY_KEY: CF_KEY });
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(Buffer.from(await out.arrayBuffer()));
        return;
      }
      const body = JSON.parse(raw.toString() || '{}');
      if (body.target_lang === 'te') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ code: 5006, message: 'te is not one of [afrikaans, amharic]' }], messages: [], result: null }));
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, errors: [], messages: [], result: { translated_text: `[${body.target_lang}] ${body.text}` } }));
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/client/v4`, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }) };
}

const CF_KEY = 'cf-relay-test-key-' + 'Q4r5S6t7'.repeat(3); // fake
const CF_ACCOUNT = 'fedcba9876543210fedcba9876543210';
const cfEnv = (url) => ({ TRANSLATE_PROVIDER: 'cloudflare', CLOUDFLARE_ACCOUNT_ID: CF_ACCOUNT, CLOUDFLARE_API_TOKEN: CF_KEY, CLOUDFLARE_AI_URL: url });

const has = (msg) => (lines) => lines.some((o) => o.msg === msg);
const find = (lines, msg) => lines.find((o) => o.msg === msg);

test('the startup line says what is switched on and prints no secret', async () => {
  const { lines, text } = await run({ NODE_ENV: 'production', APP_SECRET: SIGNING_SECRET, TRUST_PROXY: '1', TRANSLATE_PROVIDER: 'none' }, has('startup'));
  const s = find(lines, 'startup');
  assert.equal(s.level, 'info');
  assert.equal(typeof s.t, 'string');
  assert.equal(typeof s.version, 'string');
  assert.match(s.node, /^v\d+/);
  assert.equal(s.env, 'production');
  assert.equal(s.media, 'direct');
  assert.equal(s.livekit, false);
  assert.equal(s.turn, false);
  assert.equal(s.translate, null);
  assert.equal(s.appSecret, 'env');
  assert.equal(s.trustProxy, 1);
  assert.deepEqual(s.warnings, []);
  assert.equal(typeof s.port, 'number');
  assert.equal(text.includes(SIGNING_SECRET), false, 'the signing secret is never printed');
});

test('production with TRUST_PROXY=true and no APP_SECRET is flagged right in the startup line', async () => {
  const { lines } = await run({ NODE_ENV: 'production', TRUST_PROXY: 'true', TRANSLATE_PROVIDER: 'none' }, has('startup'));
  const s = find(lines, 'startup');
  assert.equal(s.trustProxy, true);
  assert.equal(s.appSecret, 'file');
  assert.ok(s.warnings.some((w) => /APP_SECRET is not set/.test(w)));
  assert.ok(s.warnings.some((w) => /TRUST_PROXY=true/.test(w)));
});

test('a working translation key: the probe line says ok', async () => {
  const up = await libre('ok');
  try {
    const { lines, text } = await run({ LIBRETRANSLATE_URL: up.url, LIBRETRANSLATE_KEY: LIBRE_KEY }, has('translate_probe'));
    assert.equal(find(lines, 'startup').translate, 'libretranslate');
    const p = find(lines, 'translate_probe');
    assert.equal(p.level, 'info');
    assert.equal(p.provider, 'libretranslate');
    assert.equal(p.ok, true);
    assert.equal(p.code, 'ok');
    assert.equal(p.note, undefined);
    assert.equal(text.includes(LIBRE_KEY), false);
  } finally {
    await up.close();
  }
});

test('a refused translation key: the probe line says why, and the key is not printed even though the service repeated it', async () => {
  const up = await libre('refuse');
  try {
    const { lines, text } = await run({ LIBRETRANSLATE_URL: up.url, LIBRETRANSLATE_KEY: LIBRE_KEY }, (l) => has('translate_probe')(l) && has('translate_provider_error')(l));
    const p = find(lines, 'translate_probe');
    assert.equal(p.level, 'warn');
    assert.equal(p.ok, false);
    assert.equal(p.code, 'unavailable');
    assert.equal(p.note, 'LibreTranslate error: Invalid API key *** (HTTP 403)');
    const e = find(lines, 'translate_provider_error');
    assert.equal(e.provider, 'libretranslate');
    assert.equal(e.code, 'unavailable');
    assert.equal(text.includes(LIBRE_KEY), false, 'the key is never printed');
  } finally {
    await up.close();
  }
});

test('with the Cloudflare provider the start-up also checks Telugu, and says so in the log without printing any text', async () => {
  const up = await cloudflareLike({ relay: relayWorker });
  try {
    const { lines, text } = await run(cfEnv(up.url), (l) => has('translate_probe')(l) && has('translate_probe_te')(l));
    assert.equal(find(lines, 'translate_probe').ok, true);
    const te = find(lines, 'translate_probe_te');
    assert.equal(te.level, 'info');
    assert.equal(te.provider, 'cloudflare');
    assert.equal(te.ok, true, 'English to Telugu');
    assert.equal(te.back, true, 'and Telugu back to English');
    assert.equal(te.backCode, undefined);
    assert.equal(text.includes(CF_KEY), false, 'the relay key is never printed');
    assert.equal(text.includes('తె'), false, 'the Telugu text itself is never printed');
  } finally {
    await up.close();
  }
});

test('Cloudflare used directly cannot do Telugu: the start-up log shows it instead of leaving it to the first caption', async () => {
  const up = await cloudflareLike({ relay: null });
  try {
    const { lines, text } = await run(cfEnv(up.url), (l) => has('translate_probe')(l) && has('translate_probe_te')(l));
    assert.equal(find(lines, 'translate_probe').ok, true, 'other languages still work');
    const te = find(lines, 'translate_probe_te');
    assert.equal(te.level, 'warn');
    assert.equal(te.ok, false);
    assert.equal(te.code, 'unsupported');
    assert.equal(text.includes(CF_KEY), false);
  } finally {
    await up.close();
  }
});

test('other providers get no extra Telugu check at start-up', async () => {
  const up = await libre('ok');
  try {
    const { lines } = await run({ LIBRETRANSLATE_URL: up.url, LIBRETRANSLATE_KEY: LIBRE_KEY }, has('translate_probe'));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(has('translate_probe_te')(lines), false);
  } finally {
    await up.close();
  }
});

test('the AI helper is checked at start-up without using a model, and fully only when asked', async () => {
  const fake = await cloudflareLike({ relay: relayWorker });
  const env = { CLOUDFLARE_ACCOUNT_ID: 'c'.repeat(32), CLOUDFLARE_API_TOKEN: CF_KEY, CLOUDFLARE_AI_URL: fake.url, TRANSLATE_PROVIDER: 'cloudflare' };
  try {
    const plain = await run(env, (lines) => lines.some((l) => l.msg === 'assist_probe') && lines.some((l) => l.msg === 'translate_probe_te'));
    const probe = plain.lines.find((l) => l.msg === 'assist_probe');
    assert.equal(probe.ok, true);
    assert.equal(plain.lines.find((l) => l.msg === 'startup').assist, true);
    assert.ok(!plain.lines.some((l) => l.msg === 'assist_check'));
    const full = await run({ ...env, ASSIST_PROBE: 'full' }, (lines) => lines.some((l) => l.msg === 'assist_check'));
    const check = full.lines.find((l) => l.msg === 'assist_check');
    assert.deepEqual({ ok: check.ok, lang: check.lang }, { ok: true, lang: 'te' });
    assert.ok(!full.text.includes(CF_KEY));
  } finally {
    await fake.close();
  }
});
