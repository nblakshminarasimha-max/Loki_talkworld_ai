// Live translation: server proxy with mock providers (no real provider is called here).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot } from './helpers.mjs';
import { loadConfig } from '../server/config.js';
import { splitBytes, decodeEntities, normLang, createTranslator } from '../server/translate.js';

/** Starts a tiny fake provider. `handler(req, bodyText, url)` returns [status, jsonObject]. */
async function mock(handler) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      calls.push({ method: req.method, url, headers: req.headers, body });
      const [status, obj] = handler(req, body, url, calls.length);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { calls, base: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }) };
}

async function setup(env, handler) {
  const up = await mock(handler);
  const s = await boot({ MEDIA_MODE: 'direct', ...env(up.base) });
  const created = await s.api('POST', '/api/meetings', { title: 'Class', hostName: 'Hostess' });
  const id = created.body.id;
  const hostH = { 'x-host-key': created.body.hostKey };
  const host = (await s.api('POST', `/api/meetings/${id}/join`, { name: 'Hostess', hostKey: created.body.hostKey })).body;
  const guest = (await s.api('POST', `/api/meetings/${id}/join`, { name: 'Asha' })).body;
  const auth = { authorization: 'Bearer ' + guest.session };
  const tr = (body, headers = auth) => s.api('POST', '/api/translate', body, headers);
  const close = async () => { await s.close(); await up.close(); };
  return { s, up, id, hostH, host, guest, auth, tr, close };
}

const mmOk = (req, body, url) => [200, { responseData: { translatedText: `[${url.searchParams.get('langpair')}] ${url.searchParams.get('q')}` }, responseStatus: 200 }];

/* ---------------- pure helpers ---------------- */

test('splitBytes keeps every piece under the byte limit and loses nothing', () => {
  const telugu = 'నమస్కారం, మీరు ఎలా ఉన్నారు? నేను బాగున్నాను. ' .repeat(12).trim();
  const parts = splitBytes(telugu, 450);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(p, 'utf8') <= 450, 'piece too big');
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), telugu.replace(/\s+/g, ' '));
  const longWord = 'x'.repeat(1300);
  const w = splitBytes(longWord, 450);
  assert.equal(w.join(''), longWord);
  assert.ok(w.every((p) => p.length <= 450));
  assert.deepEqual(splitBytes('short', 450), ['short']);
});

test('decodeEntities and normLang', () => {
  assert.equal(decodeEntities('It&#39;s &quot;fine&quot; &amp; &lt;ok&gt; &#x1F600;'), 'It\'s "fine" & <ok> 😀');
  assert.equal(decodeEntities('&unknown; &#99999999;'), '&unknown; &#99999999;');
  assert.equal(normLang('TE'), 'te');
  assert.equal(normLang('zh-CN'), 'zh-cn');
  assert.equal(normLang('auto'), null);
  assert.equal(normLang('auto', { allowAuto: true }), 'auto');
  assert.equal(normLang('../etc'), null);
  assert.equal(normLang(''), null);
});

/* ---------------- config ---------------- */

test('provider choice is automatic, explicit when asked, and warns about missing keys', () => {
  const c = (env) => loadConfig({ DATA_DIR: '/tmp/tw-cfg', APP_SECRET: 'x'.repeat(32), ...env });
  assert.equal(c({}).translate.provider, 'mymemory');
  assert.equal(c({}).translate.dailyChars, 4500);
  assert.equal(c({ MYMEMORY_EMAIL: 'a@b.co' }).translate.dailyChars, 45000);
  assert.equal(c({ GOOGLE_TRANSLATE_KEY: 'k' }).translate.provider, 'google');
  assert.equal(c({ AZURE_TRANSLATOR_KEY: 'k', AZURE_TRANSLATOR_REGION: 'centralindia' }).translate.provider, 'azure');
  const onlyKey = c({ AZURE_TRANSLATOR_KEY: 'k' });
  assert.equal(onlyKey.translate.provider, 'mymemory');
  assert.ok(onlyKey.warnings.some((w) => /AZURE_TRANSLATOR_REGION/.test(w)));
  const cf = c({ CLOUDFLARE_ACCOUNT_ID: 'acc1', CLOUDFLARE_API_TOKEN: 'tok1' });
  assert.equal(cf.translate.provider, 'cloudflare');
  assert.equal(cf.translate.dailyChars, 40000);
  assert.equal(c({ CLOUDFLARE_ACCOUNT_ID: 'acc1', CLOUDFLARE_API_TOKEN: 'tok1', AZURE_TRANSLATOR_KEY: 'k', AZURE_TRANSLATOR_REGION: 'r' }).translate.provider, 'azure', 'Azure is preferred when both are set');
  const half = c({ CLOUDFLARE_ACCOUNT_ID: 'acc1' });
  assert.equal(half.translate.provider, 'mymemory');
  assert.ok(half.warnings.some((w) => /CLOUDFLARE_API_TOKEN/.test(w)));
  assert.equal(c({ LIBRETRANSLATE_URL: 'https://lt.example.org/' }).translate.libreUrl, 'https://lt.example.org');
  assert.equal(c({ LIBRETRANSLATE_URL: 'https://lt.example.org' }).translate.provider, 'libretranslate');
  assert.equal(c({ LIBRETRANSLATE_URL: 'https://lt.example.org' }).translate.dailyChars, 0);
  assert.equal(c({ TRANSLATE_PROVIDER: 'none' }).translate.enabled, false);
  const bad = c({ TRANSLATE_PROVIDER: 'google' });
  assert.equal(bad.translate.provider, 'mymemory');
  assert.ok(bad.warnings.some((w) => /TRANSLATE_PROVIDER=google/.test(w)));
  assert.ok(c({ TRANSLATE_PROVIDER: 'klingon' }).warnings.some((w) => /not known/.test(w)));
  assert.equal(c({ TRANSLATE_DAILY_CHARS: '100' }).translate.dailyChars, 100);
  assert.equal(c({ TRANSLATE_DAILY_CHARS: '0' }).translate.dailyChars, 0);
});

test('config endpoint tells the page whether translation is on, and never leaks keys', async () => {
  const t = await boot({ MEDIA_MODE: 'direct', GOOGLE_TRANSLATE_KEY: 'SECRET-KEY-123', GOOGLE_TRANSLATE_URL: 'http://127.0.0.1:1/x' });
  const r = await t.api('GET', '/api/config');
  assert.deepEqual(r.body.translate, { enabled: true, provider: 'google', maxChars: 500 });
  const st = await t.api('GET', '/api/translate/status');
  assert.equal(JSON.stringify([r.body, st.body]).includes('SECRET-KEY-123'), false);
  await t.close();
  const off = await boot({ MEDIA_MODE: 'direct', TRANSLATE_PROVIDER: 'none' });
  assert.deepEqual((await off.api('GET', '/api/config')).body.translate, { enabled: false, provider: null, maxChars: 0 });
  await off.close();
});

/* ---------------- API: who may call it, validation ---------------- */

test('translate needs a meeting session and valid input', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), mmOk);
  assert.equal((await x.tr({ text: 'hi', from: 'en', to: 'te' }, {})).status, 401);
  assert.equal((await x.tr({ text: 'hi', from: 'en', to: 'te' }, { authorization: 'Bearer nope' })).status, 401);
  // a join ticket for the media server is not a session
  assert.equal((await x.tr({ text: 'hi', from: 'en', to: 'te' }, { authorization: 'Bearer ' + x.guest.rtc?.token })).status, 401);
  assert.equal((await x.tr({ text: 5, to: 'te' })).status, 400);
  assert.equal((await x.tr({ text: '   ', to: 'te' })).status, 400);
  assert.equal((await x.tr({ text: 'hi' })).status, 400);
  assert.equal((await x.tr({ text: 'hi', to: '../../x' })).status, 400);
  assert.equal((await x.tr({ text: 'hi', from: 'e!', to: 'te' })).status, 400);
  assert.equal(x.up.calls.length, 0, 'invalid requests must not reach the provider');
  const ok = await x.tr({ text: 'Good morning', from: 'en', to: 'te' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.text, '[en|te] Good morning');
  assert.equal(ok.body.provider, 'mymemory');
  assert.equal(ok.body.cached, false);
  await x.close();
});

test('removed people and ended meetings cannot translate', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), mmOk);
  assert.equal((await x.tr({ text: 'hi', from: 'en', to: 'te' })).status, 200);
  assert.equal((await x.s.api('POST', `/api/meetings/${x.id}/host/remove`, { identity: x.guest.identity }, x.hostH)).status, 200);
  const r = await x.tr({ text: 'hello again', from: 'en', to: 'te' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'removed');
  // purge the meeting: its sessions stop working
  x.s.store.map.delete(x.id);
  const gone = await x.tr({ text: 'hi', from: 'en', to: 'te' }, { authorization: 'Bearer ' + x.host.session });
  assert.equal(gone.status, 401);
  await x.close();
});

test('translation switched off gives a clear message and no provider call', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', TRANSLATE_PROVIDER: 'none' }), mmOk);
  const r = await x.tr({ text: 'hi', from: 'en', to: 'te' });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, 'disabled');
  assert.equal(x.up.calls.length, 0);
  await x.close();
});

/* ---------------- caching, dedupe, same language ---------------- */

test('same language is returned without calling the provider; repeats come from the cache', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), mmOk);
  const same = await x.tr({ text: 'Hello', from: 'en', to: 'en-GB' });
  assert.equal(same.body.same, true);
  assert.equal(same.body.text, 'Hello');
  assert.equal(x.up.calls.length, 0);
  const a = await x.tr({ text: 'Hello team', from: 'en', to: 'hi' });
  const b = await x.tr({ text: '  Hello   team ', from: 'en', to: 'hi' });
  assert.equal(a.body.cached, false);
  assert.equal(b.body.cached, true, 'whitespace differences still hit the cache');
  assert.equal(b.body.text, a.body.text);
  assert.equal(x.up.calls.length, 1);
  await x.tr({ text: 'Hello team', from: 'en', to: 'ta' });
  assert.equal(x.up.calls.length, 2, 'a different target language is a different entry');
  await x.close();
});

test('the same sentence asked by many listeners at once is translated once', async () => {
  const gate = { release: null };
  const up = await mock(() => [200, { responseData: { translatedText: 'ఒకటి' }, responseStatus: 200 }]);
  // slow down the provider so all requests overlap
  const slowFetch = async (...a) => { await new Promise((r) => setTimeout(r, 150)); return fetch(...a); };
  const s = await boot({ MEDIA_MODE: 'direct', MYMEMORY_URL: up.base + '/get' }, { fetchImpl: slowFetch });
  const c = await s.api('POST', '/api/meetings', { title: 'T', hostName: 'H' });
  const j = (await s.api('POST', `/api/meetings/${c.body.id}/join`, { name: 'A' })).body;
  const auth = { authorization: 'Bearer ' + j.session };
  const rs = await Promise.all(Array.from({ length: 6 }, () => s.api('POST', '/api/translate', { text: 'one', from: 'en', to: 'te' }, auth)));
  assert.ok(rs.every((r) => r.status === 200 && r.body.text === 'ఒకటి'));
  assert.equal(up.calls.length, 1, 'in-flight requests for the same text share one provider call');
  void gate;
  await s.close();
  await up.close();
});

/* ---------------- MyMemory specifics ---------------- */

test('long text is split into provider-sized pieces and joined back', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', TRANSLATE_DAILY_CHARS: '0' }), (req, body, url) => {
    const q = url.searchParams.get('q');
    if (Buffer.byteLength(q, 'utf8') > 500) return [200, { responseData: { translatedText: 'QUERY LENGTH LIMIT EXCEEDED. MAX ALLOWED QUERY : 500 CHARS' }, responseStatus: 403 }];
    return [200, { responseData: { translatedText: q.toUpperCase() }, responseStatus: '200' }];
  });
  const text = 'This is a sentence that goes on for a while. '.repeat(11).trim(); // ~ 500 chars
  const r = await x.tr({ text, from: 'en', to: 'te' });
  assert.equal(r.status, 200);
  assert.ok(x.up.calls.length >= 2);
  assert.equal(r.body.text, text.toUpperCase());
  const te = 'నేను రేపు సమావేశానికి వస్తాను. '.repeat(14).trim();
  const r2 = await x.tr({ text: te, from: 'te', to: 'en' });
  assert.equal(r2.status, 200, 'Telugu uses 3 bytes per letter, so it needs more pieces');
  await x.close();
});

test('MyMemory quirks: entities, string status, email, auto-detect, zh code', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', MYMEMORY_EMAIL: 'me@example.com' }),
    (req, body, url) => [200, { responseData: { translatedText: 'It&#39;s &quot;ok&quot; ' + url.searchParams.get('langpair') }, responseStatus: '200' }]);
  const r = await x.tr({ text: 'hello', from: 'auto', to: 'zh' });
  assert.equal(r.body.text, 'It\'s "ok" Autodetect|zh-CN');
  assert.equal(x.up.calls[0].url.searchParams.get('de'), 'me@example.com');
  await x.close();
});

test('provider quota becomes a friendly 429 and later calls do not hit the provider again', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), (req, body, url, n) => n === 1
    ? mmOk(req, body, url)
    : [200, { responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 05 HOURS' }, responseStatus: 429, quotaFinished: true }]);
  assert.equal((await x.tr({ text: 'first', from: 'en', to: 'te' })).status, 200);
  const q = await x.tr({ text: 'second', from: 'en', to: 'te' });
  assert.equal(q.status, 429);
  assert.equal(q.body.error.code, 'quota');
  assert.ok(q.body.error.retryAfter >= 60 && q.body.error.retryAfter <= 900, 'a provider-side limit is looked at again within 15 minutes');
  assert.ok(Number(q.headers.get('retry-after')) >= 60);
  assert.doesNotMatch(JSON.stringify(q.body), /MYMEMORY WARNING/);
  const calls = x.up.calls.length;
  const again = await x.tr({ text: 'third', from: 'en', to: 'te' });
  assert.equal(again.body.error.code, 'quota');
  assert.equal(x.up.calls.length, calls, 'no more provider calls once the quota is known to be used up');
  const cachedStill = await x.tr({ text: 'first', from: 'en', to: 'te' });
  assert.equal(cachedStill.status, 200, 'cached sentences still work');
  assert.equal(cachedStill.body.cached, true);
  await x.close();
});

test('our own daily limit protects the free quota', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', TRANSLATE_DAILY_CHARS: '30' }), mmOk);
  assert.equal((await x.tr({ text: 'twelve chars', from: 'en', to: 'te' })).status, 200);
  assert.equal((await x.tr({ text: 'another twelve', from: 'en', to: 'te' })).status, 200);
  const over = await x.tr({ text: 'this one goes over the limit', from: 'en', to: 'te' });
  assert.equal(over.status, 429);
  assert.equal(over.body.error.code, 'quota');
  assert.equal(x.up.calls.length, 2);
  const st = (await x.s.api('GET', '/api/translate/status')).body;
  assert.equal(st.paused, 'quota');
  assert.equal(st.dailyChars, 30);
  assert.equal(st.usedToday, 12 + 14);
  await x.close();
});

/* ---------------- other providers ---------------- */

test('Google Cloud Translation request and response shape', async () => {
  const x = await setup((b) => ({ GOOGLE_TRANSLATE_URL: b + '/v2', GOOGLE_TRANSLATE_KEY: 'G-KEY-1' }),
    (req, body) => { const j = JSON.parse(body); return [200, { data: { translations: [{ translatedText: `G:${j.source || '?'}>${j.target}:${j.q}` }] } }]; });
  const r = await x.tr({ text: 'How are you', from: 'en', to: 'zh' });
  assert.equal(r.body.provider, 'google');
  assert.equal(r.body.text, 'G:en>zh-CN:How are you');
  const call = x.up.calls[0];
  assert.equal(call.url.searchParams.get('key'), 'G-KEY-1');
  assert.equal(JSON.parse(call.body).format, 'text');
  const auto = await x.tr({ text: 'Namaste', from: 'auto', to: 'en' });
  assert.equal(auto.body.text, 'G:?>en:Namaste');
  assert.equal(JSON.stringify([r.body, auto.body]).includes('G-KEY-1'), false);
  await x.close();
});

test('Azure Translator request and response shape', async () => {
  const x = await setup((b) => ({ AZURE_TRANSLATOR_URL: b, AZURE_TRANSLATOR_KEY: 'AZ-KEY-1', AZURE_TRANSLATOR_REGION: 'centralindia' }),
    (req, body, url) => [200, [{ translations: [{ text: `Z:${url.searchParams.get('from') || '?'}>${url.searchParams.get('to')}:${JSON.parse(body)[0].Text}`, to: 'x' }] }]]);
  const r = await x.tr({ text: 'See you soon', from: 'en', to: 'hi' });
  assert.equal(r.body.provider, 'azure');
  assert.equal(r.body.text, 'Z:en>hi:See you soon');
  const h = x.up.calls[0].headers;
  assert.equal(h['ocp-apim-subscription-key'], 'AZ-KEY-1');
  assert.equal(h['ocp-apim-subscription-region'], 'centralindia');
  assert.equal(x.up.calls[0].url.searchParams.get('api-version'), '3.0');
  assert.equal((await x.tr({ text: 'Nihao', from: 'zh', to: 'en' })).body.text, 'Z:zh-Hans>en:Nihao');
  assert.equal(JSON.stringify(r.body).includes('AZ-KEY-1'), false);
  await x.close();
});

test('Cloudflare Workers AI request and response shape', async () => {
  let mode = 'ok';
  const x = await setup((b) => ({ CLOUDFLARE_AI_URL: b + '/client/v4', CLOUDFLARE_ACCOUNT_ID: 'ACC-1', CLOUDFLARE_API_TOKEN: 'CF-TOKEN-1' }),
    (req, body) => {
      if (mode === 'limit') return [429, { success: false, errors: [{ code: 4006, message: 'you have used up your daily free allocation of 10,000 neurons' }], messages: [], result: null }];
      const j = JSON.parse(body);
      return [200, { result: { translated_text: `C:${j.source_lang}>${j.target_lang}:${j.text}` }, success: true, errors: [], messages: [] }];
    });
  const r = await x.tr({ text: 'Thank you', from: 'en', to: 'te' });
  assert.equal(r.body.provider, 'cloudflare');
  assert.equal(r.body.text, 'C:en>te:Thank you');
  const call = x.up.calls[0];
  assert.equal(call.url.pathname, '/client/v4/accounts/ACC-1/ai/run/@cf/meta/m2m100-1.2b');
  assert.equal(call.headers.authorization, 'Bearer CF-TOKEN-1');
  assert.equal((await x.tr({ text: 'Magandang umaga', from: 'fil', to: 'en' })).body.text, 'C:tl>en:Magandang umaga');
  const auto = await x.tr({ text: 'who knows', from: 'auto', to: 'en' });
  assert.equal(auto.status, 422, 'this model cannot detect the source language');
  assert.equal(auto.body.error.code, 'unsupported');
  mode = 'limit';
  const lim = await x.tr({ text: 'over the free allowance', from: 'en', to: 'te' });
  assert.equal(lim.status, 429);
  assert.equal(lim.body.error.code, 'quota');
  const st = (await x.s.api('GET', '/api/translate/status?probe=1')).body;
  assert.match(st.probe.note, /Cloudflare error 4006/);
  assert.equal(JSON.stringify([r.body, lim.body, st]).includes('CF-TOKEN-1'), false);
  await x.close();
});

test('LibreTranslate request and response shape (key optional)', async () => {
  const x = await setup((b) => ({ LIBRETRANSLATE_URL: b, LIBRETRANSLATE_KEY: 'LT-KEY-1' }),
    (req, body) => { const j = JSON.parse(body); return [200, { translatedText: `L:${j.source}>${j.target}:${j.q}` }]; });
  const r = await x.tr({ text: 'Welcome', from: 'auto', to: 'te' });
  assert.equal(r.body.provider, 'libretranslate');
  assert.equal(r.body.text, 'L:auto>te:Welcome');
  assert.equal(JSON.parse(x.up.calls[0].body).api_key, 'LT-KEY-1');
  assert.equal(x.up.calls[0].url.pathname, '/translate');
  await x.close();
});

/* ---------------- failures ---------------- */

test('provider errors map to clear codes; the breaker pauses calls after repeated failures', async () => {
  let mode = 500;
  const x = await setup((b) => ({ LIBRETRANSLATE_URL: b }), () => [mode, { error: 'boom' }]);
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await x.tr({ text: 'fail ' + i, from: 'en', to: 'te' })).body.error.code);
  assert.deepEqual(codes, Array(5).fill('upstream'));
  const callsBefore = x.up.calls.length;
  const paused = await x.tr({ text: 'paused', from: 'en', to: 'te' });
  assert.equal(paused.status, 503);
  assert.equal(paused.body.error.code, 'unavailable');
  assert.equal(x.up.calls.length, callsBefore, 'breaker is open: the provider is left alone');
  assert.equal((await x.s.api('GET', '/api/translate/status')).body.paused, 'errors');
  await x.close();

  mode = 400;
  const y = await setup((b) => ({ LIBRETRANSLATE_URL: b }), () => [mode, { error: 'Unsupported' }]);
  const u = await y.tr({ text: 'hi', from: 'en', to: 'te' });
  assert.equal(u.status, 422);
  assert.equal(u.body.error.code, 'unsupported');
  mode = 403;
  const f = await y.tr({ text: 'hi2', from: 'en', to: 'te' });
  assert.equal(f.status, 503, 'a refused key is reported as the service being unavailable, without exposing details');
  await y.close();
});

test('provider that is unreachable or slow gives a polite 503', async () => {
  const s = await boot({ MEDIA_MODE: 'direct', LIBRETRANSLATE_URL: 'http://127.0.0.1:9' });
  const c = await s.api('POST', '/api/meetings', { title: 'T', hostName: 'H' });
  const j = (await s.api('POST', `/api/meetings/${c.body.id}/join`, { name: 'A' })).body;
  const r = await s.api('POST', '/api/translate', { text: 'hi', from: 'en', to: 'te' }, { authorization: 'Bearer ' + j.session });
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, 'unavailable');
  await s.close();

  const tr = createTranslator({ provider: 'libretranslate', enabled: true, libreUrl: 'http://x', dailyChars: 0, maxChars: 500, timeoutMs: 40 },
    { fetchImpl: (u, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  await assert.rejects(() => tr.translate({ text: 'slow', from: 'en', to: 'te' }), (e) => e.code === 'unavailable' && /too long/.test(e.message));
});

/* ---------------- limits, status, privacy ---------------- */

test('each person is rate limited separately', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), mmOk);
  await x.tr({ text: 'ping', from: 'en', to: 'te' });
  let last;
  for (let i = 0; i < 95; i++) last = await x.tr({ text: 'ping', from: 'en', to: 'te' });
  assert.equal(last.status, 429);
  assert.equal(last.body.error.code, 'rate_limited');
  const other = await x.s.api('POST', '/api/translate', { text: 'ping', from: 'en', to: 'te' }, { authorization: 'Bearer ' + x.host.session });
  assert.equal(other.status, 200, 'another person is not affected');
  await x.close();
});

test('status endpoint: numbers only; probe is cached and makes at most one provider call', async () => {
  const x = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), mmOk);
  await x.tr({ text: 'secret meeting words', from: 'en', to: 'te' });
  const plain = await x.s.api('GET', '/api/translate/status');
  assert.equal(plain.status, 200);
  assert.equal(plain.body.provider, 'mymemory');
  assert.equal(JSON.stringify(plain.body).includes('secret'), false);
  assert.equal(plain.body.probe, undefined);
  const before = x.up.calls.length;
  const p1 = await x.s.api('GET', '/api/translate/status?probe=1');
  const p2 = await x.s.api('GET', '/api/translate/status?probe=1');
  assert.equal(p1.body.probe.ok, true);
  assert.equal(p2.body.probe.ok, true);
  assert.equal(x.up.calls.length, before + 1);
  await x.close();

  const bad = await setup((b) => ({ LIBRETRANSLATE_URL: b }), () => [500, {}]);
  assert.equal((await bad.s.api('GET', '/api/translate/status?probe=1')).body.probe.ok, false);
  await bad.close();

  // when the provider says its limit is reached, the probe shows the provider's own words (no user text) so the owner can see why
  const lim = await setup((b) => ({ MYMEMORY_URL: b + '/get' }), () => [200, { responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY. NEXT AVAILABLE IN 05 HOURS' }, responseStatus: 429, quotaFinished: true }]);
  await lim.tr({ text: 'private words', from: 'en', to: 'te' });
  const pr = (await lim.s.api('GET', '/api/translate/status?probe=1')).body;
  assert.equal(pr.paused, 'quota');
  assert.equal(pr.probe.ok, false);
  assert.match(pr.probe.note, /MYMEMORY WARNING/);
  assert.equal(JSON.stringify(pr).includes('private words'), false);
  await lim.close();

  // a plain HTTP 429 from the provider is explained too
  const http429 = await setup((b) => ({ LIBRETRANSLATE_URL: b }), () => [429, { error: 'Slowdown' }]);
  const pr429 = (await http429.s.api('GET', '/api/translate/status?probe=1')).body;
  assert.equal(pr429.probe.code, 'quota');
  assert.match(pr429.probe.note, /HTTP 429/);
  await http429.close();
});

test('translated or original text is never written to the console', async () => {
  const seen = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  for (const k of Object.keys(orig)) console[k] = (...a) => seen.push(a.join(' '));
  try {
    const x = await setup((b) => ({ MYMEMORY_URL: b + '/get', MYMEMORY_EMAIL: 'private@example.com' }), mmOk);
    await x.tr({ text: 'confidential salary talk', from: 'en', to: 'te' });
    await x.tr({ text: '', from: 'en', to: 'te' });
    await x.close();
  } finally {
    Object.assign(console, orig);
  }
  assert.equal(seen.join('\n').includes('confidential'), false);
  assert.equal(seen.join('\n').includes('private@example.com'), false);
});
