// The browser-side translation helper: cache, shared requests, and polite backing off (no browser needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function load() {
  const TW = { h() {} }; // no TW.Room here, so only the helper part runs
  const sandbox = { TW, console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'public/js/translate.js'), 'utf8'), sandbox, { filename: 'translate.js' });
  return TW.makeTranslateClient;
}

const err = (code, extra = {}) => Object.assign(new Error(code), { code, extra });

test('same language and empty text never call the server', async () => {
  const make = load();
  let calls = 0;
  const c = make({ call: async () => { calls++; return { text: 'x' }; } });
  const a = await c.translate('hello', 'en', 'en-GB');
  assert.equal(a.text, 'hello');
  assert.equal(a.same, true);
  const b = await c.translate('   ', 'en', 'te');
  assert.equal(b.text, '');
  assert.equal(b.same, true);
  assert.equal(calls, 0);
});

test('answers are remembered and identical asks share one request', async () => {
  const make = load();
  let calls = 0;
  const c = make({ call: async ({ text, from, to }) => { calls++; await new Promise((r) => setTimeout(r, 20)); return { text: `[${from}>${to}] ${text}` }; } });
  const rs = await Promise.all([c.translate('Good  morning', 'en', 'te'), c.translate('Good morning', 'en', 'te'), c.translate(' Good morning ', 'en', 'te')]);
  assert.equal(calls, 1);
  assert.ok(rs.every((r) => r.text === '[en>te] Good morning'));
  const again = await c.translate('Good morning', 'en', 'te');
  assert.equal(again.cached, true);
  assert.equal(calls, 1);
  await c.translate('Good morning', 'en', 'hi');
  assert.equal(calls, 2);
});

test('an answer equal to the input is reported as "same" so nothing is shown twice', async () => {
  const make = load();
  const c = make({ call: async ({ text }) => ({ text }) });
  assert.equal((await c.translate('OK', 'auto', 'te')).same, true);
});

test('quota: pauses until the reset time, no more requests, cached answers still work', async () => {
  const make = load();
  let t = 1_000_000;
  let calls = 0;
  const c = make({ now: () => t, call: async ({ text }) => { calls++; if (text === 'boom') throw err('quota', { retryAfter: 7200 }); return { text: 'T:' + text }; } });
  await c.translate('first', 'en', 'te');
  await assert.rejects(() => c.translate('boom', 'en', 'te'), (e) => e.code === 'quota');
  assert.equal(calls, 2);
  await assert.rejects(() => c.translate('another', 'en', 'te'), (e) => e.code === 'quota' && e.retryAfter > 7000);
  assert.equal(calls, 2, 'paused: no request is made');
  assert.equal((await c.translate('first', 'en', 'te')).text, 'T:first');
  assert.equal(c.status().paused, 'quota');
  t += 7201 * 1000;
  assert.equal((await c.translate('another', 'en', 'te')).text, 'T:another');
  assert.equal(c.status().paused, null);
});

test('rate limit and outages back off briefly; a switched-off server stops all asks', async () => {
  const make = load();
  let t = 0;
  let mode = 'rate_limited';
  let calls = 0;
  const c = make({ now: () => t, call: async ({ text }) => { calls++; if (mode) throw err(mode, mode === 'rate_limited' ? { retryAfter: 5 } : {}); return { text: 'T:' + text }; } });
  await assert.rejects(() => c.translate('a', 'en', 'te'), (e) => e.code === 'rate_limited');
  await assert.rejects(() => c.translate('b', 'en', 'te'), (e) => e.code === 'rate_limited');
  assert.equal(calls, 1);
  t += 6000;
  mode = 'unavailable';
  await assert.rejects(() => c.translate('c', 'en', 'te'), (e) => e.code === 'unavailable');
  await assert.rejects(() => c.translate('d', 'en', 'te'), (e) => e.code === 'unavailable');
  assert.equal(calls, 2);
  t += 16000;
  mode = null;
  assert.equal((await c.translate('e', 'en', 'te')).text, 'T:e');

  mode = 'disabled';
  await assert.rejects(() => c.translate('f', 'en', 'te'), (e) => e.code === 'disabled');
  const n = calls;
  await assert.rejects(() => c.translate('g', 'en', 'te'), (e) => e.code === 'disabled');
  assert.equal(calls, n);
  c.reset();
  mode = null;
  assert.equal((await c.translate('g', 'en', 'te')).text, 'T:g');
});

test('an unsupported language pair is remembered but other pairs keep working', async () => {
  const make = load();
  let calls = 0;
  const c = make({ call: async ({ text, to }) => { calls++; if (to === 'sw') throw err('unsupported'); return { text: 'T:' + text }; } });
  await assert.rejects(() => c.translate('x', 'te', 'sw'), (e) => e.code === 'unsupported');
  await assert.rejects(() => c.translate('y', 'te', 'sw'), (e) => e.code === 'unsupported');
  assert.equal(calls, 1);
  assert.equal((await c.translate('y', 'te', 'en')).text, 'T:y');
});

test('the cache stays small', async () => {
  const make = load();
  const c = make({ max: 5, call: async ({ text }) => ({ text: 'T:' + text }) });
  for (let i = 0; i < 20; i++) await c.translate('m' + i, 'en', 'te');
  assert.equal(c.status().cached, 5);
});
