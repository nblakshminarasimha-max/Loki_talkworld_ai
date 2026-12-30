// The AI helper through the whole server: the real relay Worker with a fake Workers AI binding behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { boot } from './helpers.mjs';
import worker from '../cloudflare/translate-relay/worker.js';
import { loadConfig } from '../server/config.js';
import { createAssist, cleanTranscript, fit } from '../server/assist.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const KEY = 'assist-test-key-' + 'm4Q7'.repeat(8); // fake
const SEA = '@cf/aisingapore/gemma-sea-lion-v4-27b-it';
const chat = (content) => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const SUMMARY = 'TOPICS\n- The demo\nDECISIONS\n- Demo on Tuesday\nNEXT STEPS\n- Priya sends the invite';
const EXPLAIN = 'It means the work must be done by Friday.\n- deadline: the last day to finish.';

/** The relay Worker behind a real HTTP port. `ai` answers for Workers AI; `asked` keeps what the models were given. */
async function relay({ fail } = {}) {
  const asked = [];
  let hits = 0;
  const ai = {
    run: async (model, input) => {
      asked.push({ model, input });
      if (fail) throw new Error(fail);
      if (model.includes('indictrans')) return { translations: input.text.map((t) => `తె ${t}`) };
      if (model.includes('m2m100')) return { translated_text: `[${input.target_lang}] ${input.text}` };
      return chat(input.messages[0].content.startsWith('You summarize') ? SUMMARY : EXPLAIN);
    },
  };
  const srv = http.createServer(async (req, res) => {
    hits += 1;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const out = await worker.fetch(new Request('http://relay.test' + req.url, {
      method: req.method, headers: { authorization: req.headers.authorization || '' }, body: Buffer.concat(chunks),
    }), { AI: ai, RELAY_KEY: KEY });
    res.writeHead(out.status, { 'content-type': 'application/json' });
    res.end(Buffer.from(await out.arrayBuffer()));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    asked, hits: () => hits,
    url: `http://127.0.0.1:${srv.address().port}/client/v4`,
    close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
  };
}

const envFor = (url, extra = {}) => ({
  MEDIA_MODE: 'direct', CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: KEY, CLOUDFLARE_AI_URL: url, TRANSLATE_PROVIDER: 'cloudflare', ...extra,
});

async function setup({ env = {}, relayOpts = {} } = {}) {
  const up = await relay(relayOpts);
  const logs = [];
  const s = await boot(envFor(up.url, env), { log: (l) => logs.push(l) });
  const notices = [];
  const send = s.adapter.sendCtl.bind(s.adapter);
  s.adapter.sendCtl = (room, to, data) => { notices.push({ room, to, data }); return send(room, to, data); };
  const created = await s.api('POST', '/api/meetings', { title: 'Class', hostName: 'Hostess' });
  const id = created.body.id;
  const join = async (name, lang = 'en') => (await s.api('POST', `/api/meetings/${id}/join`, { name, lang })).body;
  const guest = await join('Asha', 'te');
  const assist = (body, who = guest) => s.api('POST', '/api/assist', body, who ? { authorization: 'Bearer ' + who.session } : {});
  const close = async () => { await s.close(); await up.close(); };
  return { s, up, id, join, guest, assist, notices, logs, close };
}

test('AI help is offered only with a relay Worker address, and can be switched off', () => {
  const cf = { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_API_TOKEN: KEY };
  assert.equal(loadConfig({ ...cf, CLOUDFLARE_AI_URL: 'https://x.workers.dev/client/v4' }).assist.enabled, true);
  assert.equal(loadConfig(cf).assist.enabled, false, 'Cloudflare’s own API has no assistant route');
  assert.equal(loadConfig({ ...cf, CLOUDFLARE_AI_URL: 'https://x.workers.dev/client/v4', ASSIST: 'off' }).assist.enabled, false);
  assert.equal(loadConfig({ CLOUDFLARE_AI_URL: 'https://x.workers.dev/client/v4' }).assist.enabled, false, 'no key, no AI');
});

test('explain: needs a session, answers in the reader’s language, and the log never holds the words', async () => {
  const t = await setup();
  try {
    assert.equal((await t.s.api('GET', '/api/config')).body.assist.enabled, true);
    const none = await t.assist({ task: 'explain', text: 'secret words' }, null);
    assert.equal(none.status, 401);
    const r = await t.assist({ task: 'explain', text: 'Finish it before the deadline, secret words' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { lang: 'te', explanation: 'తె It means the work must be done by Friday.', words: [{ word: 'deadline', meaning: 'తె the last day to finish.' }] });
    const english = await t.assist({ task: 'explain', text: 'x', to: 'en-US' });
    assert.equal(english.body.lang, 'en');
    for (const bad of [{ task: 'chat', text: 'x' }, { task: 'explain' }, { task: 'explain', text: '   ' }, { task: 'explain', text: 'x', to: '../' }]) {
      assert.equal((await t.assist(bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal(t.notices.length, 0, 'explaining one message tells nobody else');
    const text = t.logs.join('\n');
    assert.ok(text.includes('"route":"/api/assist"'));
    assert.ok(!text.includes('secret words') && !text.includes(KEY));
  } finally {
    await t.close();
  }
});

test('summary: a long Telugu transcript is accepted, the newest lines are kept and everyone is told', async () => {
  const t = await setup();
  try {
    const line = 'లక్ష్మి: ' + 'ఈ వారం విడుదల గురించి మాట్లాడదాం '.repeat(8);
    const transcript = [...Array(50)].map((_, i) => `${i} ${line}`).join('\n'); // about 13,000 characters: far over 8 KB
    const r = await t.assist({ task: 'summary', text: transcript, to: 'en' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { lang: 'en', topics: ['The demo'], decisions: ['Demo on Tuesday'], next: ['Priya sends the invite'] });
    const sent = t.up.asked[0].input.messages.at(-1).content;
    assert.ok(sent.length <= 8000 + 30);
    assert.ok(sent.includes('\n49 ') && !sent.includes('\n0 '), 'the oldest lines were dropped');
    assert.deepEqual(t.notices, [{ room: t.id, to: null, data: { type: 'notice', kind: 'summary', name: 'Asha' } }]);

    const big = await t.s.api('POST', '/api/translate', { text: 'x'.repeat(9000), from: 'en', to: 'te' }, { authorization: 'Bearer ' + t.guest.session });
    assert.equal(big.status, 413, 'other routes keep the small size limit');
  } finally {
    await t.close();
  }
});

test('limits: two summaries per person, a daily total, and a polite answer for each', async () => {
  const t = await setup({ env: { ASSIST_DAILY_EXPLAIN: '1' } });
  try {
    assert.equal((await t.assist({ task: 'summary', text: 'a: b' })).status, 200);
    assert.equal((await t.assist({ task: 'summary', text: 'a: b' })).status, 200);
    const third = await t.assist({ task: 'summary', text: 'a: b' });
    assert.equal(third.status, 429);
    assert.equal(third.body.error.code, 'rate_limited');
    assert.ok(Number(third.headers.get('retry-after')) > 0);
    const other = await t.join('Ravi');
    assert.equal((await t.assist({ task: 'summary', text: 'a: b' }, other)).status, 200, 'another person still can');

    assert.equal((await t.assist({ task: 'explain', text: 'x' })).status, 200);
    const spent = await t.assist({ task: 'explain', text: 'x' }, other);
    assert.equal(spent.status, 429);
    assert.equal(spent.body.error.code, 'quota');
    assert.match(spent.body.error.message, /00:00 UTC/);
  } finally {
    await t.close();
  }
});

test('problems with the Worker become plain errors, and a used-up allowance is not asked again', async () => {
  const t = await setup({ relayOpts: { fail: '4006: daily allocation of neurons used up' } });
  try {
    const first = await t.assist({ task: 'explain', text: 'x' });
    assert.equal(first.status, 429);
    assert.equal(first.body.error.code, 'quota');
    const calls = t.up.hits();
    assert.equal((await t.assist({ task: 'explain', text: 'y' })).status, 429);
    assert.equal(t.up.hits(), calls, 'the Worker was not asked again');
    assert.ok(t.logs.some((l) => l.includes('"msg":"assist_error"') && l.includes('"code":"quota"')));
  } finally {
    await t.close();
  }
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const make = (fetchImpl, extra = {}) => createAssist({ enabled: true, url: 'http://relay/client/v4', account: ACCOUNT, token: KEY, dailyExplain: 10, dailySummary: 10, timeoutMs: 50, ...extra }, { fetchImpl });
  const cases = [
    [answer(401, { success: false, errors: [{ code: 10000 }] }), 503, /key was refused/],
    [answer(404, { success: false, errors: [{ code: 7000 }] }), 503, /no assistant route/],
    [answer(502, { success: false, errors: [{ code: 5000 }] }), 502, /HTTP 502/],
    [answer(200, { success: true, result: { explanation: 5 } }), 502, /unexpected shape/],
    [async () => { throw new TypeError('network'); }, 503, /could not connect/],
    [(url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))), 503, /in time/],
  ];
  for (const [fetchImpl, status, note] of cases) {
    const a = make(fetchImpl);
    await assert.rejects(() => a.run({ task: 'explain', text: 'x', to: 'en' }), (e) => e.status === status && note.test(e.note), String(note));
    assert.equal(a.stats().explain, 0, 'a failed call does not use up the day');
  }
  const off = createAssist({ enabled: false });
  await assert.rejects(() => off.run({ task: 'explain', text: 'x', to: 'en' }), (e) => e.code === 'disabled');
  assert.deepEqual(await off.ping(), { ok: false, code: 'disabled' });
});

test('transcript lines are cleaned and cut at whole lines, and emoji are not split', () => {
  assert.equal(cleanTranscript('  a:  one \n\n b: two\u0000 \r\nc: three', 100), 'a: one\nb: two\nc: three');
  assert.equal(cleanTranscript('aaaa\nbbbb\ncccc', 9), 'bbbb\ncccc');
  assert.equal(cleanTranscript('aaaa\nbbbb\ncccc', 8), 'cccc');
  assert.equal(cleanTranscript('', 10), '');
  assert.equal(fit('ab😀', 3), 'ab');
  assert.equal(fit('ab😀', 4), 'ab😀');
});
