// The Cloudflare translation relay (cloudflare/translate-relay/worker.js): key first, one model, short plain text,
// Cloudflare-shaped answers, no echo of the text. The last test runs the TalkWorld server's own Cloudflare provider against it.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import worker from '../cloudflare/translate-relay/worker.js';
import { loadTranslateConfig } from '../server/config.js';
import { createTranslator } from '../server/translate.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const KEY = 'relay-test-key-' + 'k3Y9'.repeat(8); // fake
const ROUTE = `/client/v4/accounts/${ACCOUNT}/ai/run/@cf/meta/m2m100-1.2b`;
const SECRET_WORDS = 'confidential budget talk';

/** A stand-in for the Workers AI binding that records what it was asked. */
function fakeAi(answer = (input) => ({ translated_text: `[${input.target_lang}] ${input.text}` })) {
  const calls = [];
  return { calls, run: async (model, input) => { calls.push({ model, input }); return answer(input); } };
}
const call = (env, { method = 'POST', path = ROUTE, key = KEY, body = { text: 'Hello', source_lang: 'en', target_lang: 'te' }, raw } = {}) =>
  worker.fetch(new Request('https://relay.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(key === null ? {} : { authorization: 'Bearer ' + key }) },
    body: method === 'GET' || method === 'HEAD' ? undefined : (raw ?? JSON.stringify(body)),
  }), env);
const read = async (res) => ({ status: res.status, body: await res.json() });

test('without the right key nothing happens, and with no key configured everything is refused', async () => {
  const ai = fakeAi();
  for (const key of [null, 'wrong-key-' + 'x'.repeat(30), KEY.slice(0, -1), KEY + 'x', '']) {
    const r = await read(await call({ AI: ai, RELAY_KEY: KEY }, { key }));
    assert.equal(r.status, 401);
    assert.equal(r.body.success, false);
    assert.deepEqual(r.body.errors, [{ code: 10000, message: 'Authentication error' }]);
  }
  // the key given without the word Bearer does not count
  const bare = await worker.fetch(new Request('https://relay.test' + ROUTE, { method: 'POST', headers: { authorization: KEY }, body: '{}' }), { AI: ai, RELAY_KEY: KEY });
  assert.equal(bare.status, 401);
  // no key configured, or a short one: refuse even a matching header
  assert.equal((await call({ AI: ai }, { key: '' })).status, 401);
  assert.equal((await call({ AI: ai, RELAY_KEY: 'short' }, { key: 'short' })).status, 401);
  assert.equal(ai.calls.length, 0, 'the model is never reached without the key');
});

test('translates through the AI binding and answers in the Cloudflare REST shape', async () => {
  const ai = fakeAi();
  const r = await read(await call({ AI: ai, RELAY_KEY: KEY }, { body: { text: 'Good morning', source_lang: 'en', target_lang: 'hi' } }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { success: true, errors: [], messages: [], result: { translated_text: '[hi] Good morning' } });
  assert.deepEqual(ai.calls, [{ model: '@cf/meta/m2m100-1.2b', input: { text: 'Good morning', source_lang: 'en', target_lang: 'hi' } }]);
  // the path may also arrive without the /client/v4 part, or with the model name percent-encoded
  assert.equal((await call({ AI: ai, RELAY_KEY: KEY }, { path: `/accounts/${ACCOUNT}/ai/run/@cf/meta/m2m100-1.2b` })).status, 200);
  assert.equal((await call({ AI: ai, RELAY_KEY: KEY }, { path: `/client/v4/accounts/${ACCOUNT}/ai/run/%40cf/meta/m2m100-1.2b` })).status, 200);
});

test('only POST to the one translation route is served', async () => {
  const ai = fakeAi();
  const env = { AI: ai, RELAY_KEY: KEY };
  assert.equal((await call(env, { method: 'GET' })).status, 405);
  for (const path of ['/', '/client/v4/user/tokens/verify', `/client/v4/accounts/${ACCOUNT}/ai/run/@cf/meta/llama-3.1-8b-instruct`,
    `/client/v4/accounts/${ACCOUNT}/ai/run/@cf/meta/m2m100-1.2b/extra`, '/client/v4/accounts/not-an-account/ai/run/@cf/meta/m2m100-1.2b']) {
    const r = await read(await call(env, { path }));
    assert.equal(r.status, 404, path);
    assert.equal(r.body.errors[0].code, 7000);
  }
  assert.equal(ai.calls.length, 0);
});

test('bad input is turned away before the model is used', async () => {
  const ai = fakeAi();
  const env = { AI: ai, RELAY_KEY: KEY };
  const good = { text: 'Hello', source_lang: 'en', target_lang: 'te' };
  const cases = [
    [{ ...good, text: '' }, 422], [{ ...good, text: '   ' }, 422], [{ ...good, text: 5 }, 422], [{ ...good, text: 'x'.repeat(1001) }, 422],
    [{ ...good, source_lang: 'en-US' }, 422], [{ ...good, target_lang: '../x' }, 422], [{ ...good, target_lang: undefined }, 422], [{ text: 'Hello' }, 422],
  ];
  for (const [body, status] of cases) assert.equal((await call(env, { body })).status, status, JSON.stringify(body).slice(0, 60));
  assert.equal((await call(env, { raw: 'not json' })).status, 400);
  assert.equal((await call(env, { raw: '[1,2]' })).status, 422);
  assert.equal((await call(env, { raw: JSON.stringify({ ...good, text: 'x'.repeat(9000) }) })).status, 413);
  assert.equal((await call(env, { body: { ...good, text: 'x'.repeat(1000) } })).status, 200, 'the longest allowed text still works');
  assert.equal(ai.calls.length, 1);
});

test('a used-up daily allowance and other model failures give fixed words that never repeat the text', async () => {
  const used = fakeAi(() => { throw new Error('AiError: 4006: you have used up your daily free allocation of 10,000 neurons for ' + SECRET_WORDS); });
  const a = await read(await call({ AI: used, RELAY_KEY: KEY }, { body: { text: SECRET_WORDS, source_lang: 'en', target_lang: 'te' } }));
  assert.equal(a.status, 429);
  assert.equal(a.body.errors[0].code, 4006);

  const broken = fakeAi(() => { throw new Error('model crashed while reading ' + SECRET_WORDS); });
  const b = await read(await call({ AI: broken, RELAY_KEY: KEY }, { body: { text: SECRET_WORDS, source_lang: 'en', target_lang: 'te' } }));
  assert.equal(b.status, 502);
  assert.equal(b.body.errors[0].code, 5000);

  const empty = fakeAi(() => ({ translated_text: '   ' }));
  assert.equal((await call({ AI: empty, RELAY_KEY: KEY })).status, 502);
  const odd = fakeAi(() => ({ something: 'else' }));
  assert.equal((await call({ AI: odd, RELAY_KEY: KEY })).status, 502);

  assert.equal(JSON.stringify([a.body, b.body]).includes('confidential'), false);
  assert.equal(JSON.stringify([a.body, b.body]).includes(KEY), false);
});

test('the server\'s own Cloudflare provider works against the relay, including a wrong key and a used-up allowance', async () => {
  let ai = fakeAi((input) => ({ translated_text: `[${input.target_lang}] ${input.text}` }));
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const headers = { authorization: req.headers.authorization || '', 'content-type': 'application/json' };
    const out = await worker.fetch(new Request('http://relay.test' + req.url, { method: req.method, headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined }), { AI: ai, RELAY_KEY: KEY });
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}/client/v4`;
  const make = (token) => createTranslator(loadTranslateConfig({ CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_AI_URL: base, TRANSLATE_PROVIDER: 'cloudflare' }), {});
  try {
    const good = make(KEY);
    assert.equal(good.provider, 'cloudflare');
    const r = await good.translate({ text: 'How are you?', from: 'en', to: 'te' });
    assert.equal(r.text, '[te] How are you?');
    assert.deepEqual(ai.calls[0], { model: '@cf/meta/m2m100-1.2b', input: { text: 'How are you?', source_lang: 'en', target_lang: 'te' } });

    const wrong = make('wrong-key-' + 'x'.repeat(30));
    await assert.rejects(() => wrong.translate({ text: 'Hello', from: 'en', to: 'te' }), (e) => e.code === 'unavailable' && /Authentication error \(HTTP 401\)/.test(e.note));

    ai = fakeAi(() => { throw new Error('AiError 4006: daily allocation of neurons used up'); });
    const used = make(KEY);
    await assert.rejects(() => used.translate({ text: 'Hello again', from: 'en', to: 'hi' }), (e) => e.code === 'quota');
  } finally {
    await new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); });
  }
});
