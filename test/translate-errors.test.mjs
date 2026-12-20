// When translation fails, the owner must be able to see WHY (wrong key, wrong account, limit reached) in the status probe and the server log,
// and that explanation must never contain a key, an owner email, or anything a person said in a meeting.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot } from './helpers.mjs';
import { createTranslator } from '../server/translate.js';

/** A tiny fake provider. `handler(req, bodyText, url)` returns [status, jsonObject]. */
async function mock(handler) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      calls.push({ url, headers: req.headers, body });
      const [status, obj] = handler(req, body, url);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { calls, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }) };
}

// Fake values, assembled at run time so no key-shaped text sits in the repository.
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = ['fake', 'cloudflare', 'token', 'Z9y8x7w6v5u4t3s2r1q0'].join('_');
const OWNER_EMAIL = 'owner.private@example.invalid';
const SECRET_WORDS = 'confidential budget talk';

async function setup(env, handler) {
  const up = await mock(handler);
  const lines = [];
  const s = await boot({ MEDIA_MODE: 'direct', ...env(up.base) }, { log: (l) => lines.push(l) });
  const created = await s.api('POST', '/api/meetings', { title: 'Class', hostName: 'Hostess' });
  const guest = (await s.api('POST', `/api/meetings/${created.body.id}/join`, { name: 'Asha' })).body;
  const auth = { authorization: 'Bearer ' + guest.session };
  const tr = (body) => s.api('POST', '/api/translate', body, auth);
  const probe = async () => (await s.api('GET', '/api/translate/status?probe=1')).body;
  const problems = () => lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((o) => o?.msg === 'translate_provider_error');
  const close = async () => { await s.close(); await up.close(); };
  return { s, up, lines, tr, probe, problems, close };
}

const cloudflare = (b) => ({ CLOUDFLARE_AI_URL: b + '/client/v4', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: TOKEN });

test('a refused Cloudflare key is explained in the probe and logged once; the key and the words are never shown', async () => {
  // the fake provider even repeats the key back in its message, like a careless service might
  const x = await setup(cloudflare, (req) => [403, { success: false, errors: [{ code: 10000, message: `Authentication error for ${req.headers.authorization.slice(7)}` }], messages: [], result: null }]);
  try {
    const answers = [];
    for (const text of [SECRET_WORDS, SECRET_WORDS + ' two', SECRET_WORDS + ' three']) answers.push(await x.tr({ text, from: 'en', to: 'te' }));
    for (const a of answers) {
      assert.equal(a.status, 503);
      assert.equal(a.body.error.code, 'unavailable');
    }
    const p = await x.probe();
    assert.equal(p.probe.ok, false);
    assert.equal(p.probe.code, 'unavailable');
    assert.match(p.probe.note, /Cloudflare error 10000: Authentication error for \*\*\*/);
    assert.match(p.probe.note, /HTTP 403/);

    const logged = x.problems();
    assert.equal(logged.length, 1, 'the same problem is written once, not on every request');
    assert.equal(logged[0].level, 'warn');
    assert.equal(logged[0].provider, 'cloudflare');
    assert.equal(logged[0].code, 'unavailable');
    assert.equal(logged[0].note, p.probe.note);

    const everything = JSON.stringify([x.lines, p, answers.map((a) => a.body)]);
    assert.equal(everything.includes(TOKEN), false, 'the key is never shown or logged');
    assert.equal(everything.includes('confidential'), false, 'what people said is never shown or logged');
  } finally {
    await x.close();
  }
});

test('Google answers a wrong key with HTTP 400; that is treated as a key problem, with its reason', async () => {
  const x = await setup((b) => ({ GOOGLE_TRANSLATE_URL: b + '/v2', GOOGLE_TRANSLATE_KEY: 'google-key-AAAAAAAAAAAAAAAA' }),
    () => [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }]);
  try {
    const r = await x.tr({ text: 'hello there', from: 'en', to: 'te' });
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, 'unavailable');
    const p = await x.probe();
    assert.match(p.probe.note, /^Google error: API key not valid/);
    assert.match(p.probe.note, /HTTP 400/);
    assert.equal(JSON.stringify([x.lines, p]).includes('google-key-AAAA'), false);
  } finally {
    await x.close();
  }
});

test('Azure and LibreTranslate key problems are explained too', async () => {
  const az = await setup((b) => ({ AZURE_TRANSLATOR_URL: b, AZURE_TRANSLATOR_KEY: 'azure-key-BBBBBBBBBBBB', AZURE_TRANSLATOR_REGION: 'centralindia' }),
    () => [401, { error: { code: 401000, message: 'The request is not authorized because credentials are missing or invalid.' } }]);
  try {
    assert.equal((await az.tr({ text: 'hello there', from: 'en', to: 'te' })).body.error.code, 'unavailable');
    assert.match((await az.probe()).probe.note, /^Azure error 401000: The request is not authorized/);
  } finally {
    await az.close();
  }

  const lt = await setup((b) => ({ LIBRETRANSLATE_URL: b }), () => [403, { error: 'Invalid API key' }]);
  try {
    assert.equal((await lt.tr({ text: 'hello there', from: 'en', to: 'te' })).body.error.code, 'unavailable');
    assert.equal((await lt.probe()).probe.note, 'LibreTranslate error: Invalid API key (HTTP 403)');
  } finally {
    await lt.close();
  }
});

test('MyMemory limit warning is explained, and the owner email is hidden even if the provider repeats it', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', MYMEMORY_EMAIL: OWNER_EMAIL }),
    () => [200, { responseData: { translatedText: `MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. ${OWNER_EMAIL} NEXT AVAILABLE IN 05 HOURS` }, responseStatus: 429, quotaFinished: true }]);
  try {
    const r = await x.tr({ text: SECRET_WORDS, from: 'en', to: 'te' });
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, 'quota');
    const p = await x.probe();
    assert.match(p.probe.note, /MYMEMORY WARNING/);
    assert.match(p.probe.note, /\*\*\*/);
    const logged = x.problems();
    assert.equal(logged.length, 1);
    assert.equal(logged[0].code, 'quota');
    const everything = JSON.stringify([x.lines, p, r.body]);
    assert.equal(everything.includes(OWNER_EMAIL), false);
    assert.equal(everything.includes('confidential'), false);
  } finally {
    await x.close();
  }
});

test('Cloudflare 404 means a wrong account id or route: reported as a setup problem with its code', async () => {
  const x = await setup(cloudflare, () => [404, { success: false, errors: [{ code: 7000, message: 'No route for that URI' }], messages: [], result: null }]);
  try {
    const r = await x.tr({ text: 'hello there', from: 'en', to: 'te' });
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, 'unavailable');
    assert.match((await x.probe()).probe.note, /Cloudflare error 7000/);
  } finally {
    await x.close();
  }
});

test('a server error shows only the HTTP status, never the provider\'s own words', async () => {
  const x = await setup((b) => ({ LIBRETRANSLATE_URL: b }), (req, body) => [500, { error: `internal failure while handling ${JSON.parse(body).q}` }]);
  try {
    const r = await x.tr({ text: SECRET_WORDS, from: 'en', to: 'te' });
    assert.equal(r.status, 502);
    assert.equal(r.body.error.code, 'upstream');
    const p = await x.probe();
    assert.equal(p.probe.note, 'provider answered HTTP 500');
    assert.equal(JSON.stringify([x.lines, p]).includes('confidential'), false);
  } finally {
    await x.close();
  }
});

test('if a provider repeats what it was sent inside a limit message, the words are cut out', async () => {
  const x = await setup((b) => ({ LIBRETRANSLATE_URL: b }), (req, body) => [429, { error: `Slowdown: too many requests for "${JSON.parse(body).q}"` }]);
  try {
    const r = await x.tr({ text: SECRET_WORDS, from: 'en', to: 'te' });
    assert.equal(r.body.error.code, 'quota');
    const p = await x.probe();
    assert.match(p.probe.note, /Slowdown: too many requests for "…"/);
    assert.equal(JSON.stringify([x.lines, p, r.body]).includes('confidential'), false);
  } finally {
    await x.close();
  }
});

test('an ordinary unsupported-language answer is not a key problem and is not logged as one', async () => {
  const x = await setup((b) => ({ GOOGLE_TRANSLATE_URL: b + '/v2', GOOGLE_TRANSLATE_KEY: 'google-key-CCCCCCCCCCCCCCCC' }),
    () => [400, { error: { code: 400, message: 'Target language is not supported', status: 'INVALID_ARGUMENT' } }]);
  try {
    const r = await x.tr({ text: 'hello there', from: 'en', to: 'te' });
    assert.equal(r.status, 422);
    assert.equal(r.body.error.code, 'unsupported');
    assert.equal(x.problems().length, 0);
  } finally {
    await x.close();
  }
});

test('an unrelated failure afterwards does not wipe the reason shown by the probe', async () => {
  const x = await setup(cloudflare, () => [403, { success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: null }]);
  try {
    const first = await x.probe();
    assert.match(first.probe.note, /Authentication error/);
    // this model cannot detect the speaker's language, so "auto" fails by itself, before any provider call
    const auto = await x.tr({ text: 'who knows', from: 'auto', to: 'en' });
    assert.equal(auto.status, 422);
    const again = await x.probe(); // cached, so no new provider call: the old reason must still be there
    assert.equal(again.probe.note, first.probe.note);
    assert.equal(x.up.calls.length, 1);
  } finally {
    await x.close();
  }
});

test('a provider that cannot be reached is a connection problem, and a slow one says how long we waited', async () => {
  const x = await setup(() => ({ LIBRETRANSLATE_URL: 'http://127.0.0.1:9' }), () => [200, {}]);
  try {
    const r = await x.tr({ text: SECRET_WORDS, from: 'en', to: 'te' });
    assert.equal(r.status, 503);
    assert.equal(r.body.error.code, 'unavailable');
    const p = await x.probe();
    assert.match(p.probe.note, /^could not connect/);
    assert.equal(x.problems().length, 1);
    assert.equal(JSON.stringify([x.lines, p]).includes('confidential'), false);
  } finally {
    await x.close();
  }

  const lines = [];
  const slow = createTranslator({ provider: 'libretranslate', enabled: true, libreUrl: 'http://x', dailyChars: 0, maxChars: 500, timeoutMs: 40 },
    { fetchImpl: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), log: (o) => lines.push(o) });
  await assert.rejects(() => slow.translate({ text: 'slow one', from: 'en', to: 'te' }), (e) => e.code === 'unavailable' && /no answer within 0 seconds/.test(e.note));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].msg, 'translate_provider_error');
});
