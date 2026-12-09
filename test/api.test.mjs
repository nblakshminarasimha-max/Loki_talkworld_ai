import test from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.mjs';

let t;
test.before(async () => { t = await boot(); });
test.after(async () => { await t.close(); });

async function newMeeting(extra = {}) {
  const r = await t.api('POST', '/api/meetings', { title: 'Team sync', hostName: 'Ravi', ...extra });
  assert.equal(r.status, 201);
  return r.body;
}

test('health and config', async () => {
  const h = await t.api('GET', '/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.mode, 'direct');
  const c = await t.api('GET', '/api/config');
  assert.equal(c.body.features.breakouts, true);
});

test('security headers are present', async () => {
  const r = await fetch(t.base + '/api/health');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
});

test('create meeting returns id, link and a host key (never stored in clear)', async () => {
  const m = await newMeeting();
  assert.match(m.id, /^TW-[A-Z2-9]{6}$/);
  assert.equal(m.link, `/m/${m.id}`);
  assert.ok(m.hostKey.length >= 32);
  const info = await t.api('GET', `/api/meetings/${m.id}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.hostKey, undefined);
  assert.equal(info.body.hasPassword, false);
  assert.equal(t.store.get(m.id).hostKeyHash.includes(m.hostKey), false);
});

test('unknown or malformed meeting ids give a clear 404', async () => {
  for (const id of ['TW-NOPE00', '..%2F..%2Fetc', 'a'.repeat(200)]) {
    const r = await t.api('GET', `/api/meetings/${id}`);
    assert.equal(r.status, 404, id);
    assert.equal(r.body.error.code, 'not_found');
  }
});

test('invalid JSON and oversized bodies are rejected politely', async () => {
  const res = await fetch(t.base + '/api/meetings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(res.status, 400);
  const big = await fetch(t.base + '/api/meetings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x'.repeat(20000) }) });
  assert.equal(big.status, 413);
});

test('text fields are cleaned (control chars, bidi overrides, length)', async () => {
  const m = await newMeeting({ title: 'Hello\u0000‮ world ' + 'x'.repeat(200), hostName: '  Ravi\n\tK  ' });
  assert.ok(!/[\u0000‮]/.test(m.title));
  assert.ok(Array.from(m.title).length <= 80);
  assert.equal(m.hostName, 'Ravi K');
});

test('guest joins and gets credentials; host role needs the host key', async () => {
  const m = await newMeeting();
  const g = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Anil', lang: 'te' });
  assert.equal(g.status, 200);
  assert.equal(g.body.status, 'ok');
  assert.equal(g.body.role, 'guest');
  assert.ok(g.body.identity.startsWith('u_'));
  assert.ok(g.body.session && g.body.token);
  assert.equal(g.body.mode, 'direct');
  const h = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Ravi', hostKey: m.hostKey });
  assert.equal(h.body.role, 'host');
  assert.ok(h.body.identity.startsWith('h_'));
  const fake = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Eve', hostKey: 'f'.repeat(48) });
  assert.equal(fake.body.role, 'guest');
});

test('name is required; unusual names and languages are tolerated', async () => {
  const m = await newMeeting();
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: '   ' })).status, 400);
  const r = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'శ్రీనివాస్ 👋', lang: 'not a lang!!' });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'శ్రీనివాస్ 👋');
  assert.equal(r.body.lang, 'en');
});

test('password protects the meeting and is stored hashed', async () => {
  const m = await newMeeting({ password: 'secret1' });
  assert.equal((await t.api('GET', `/api/meetings/${m.id}`)).body.hasPassword, true);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'A' })).body.error.code, 'password_required');
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'A', password: 'nope' })).body.error.code, 'password_wrong');
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'A', password: 'secret1' })).status, 200);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'H', hostKey: m.hostKey })).status, 200);
  const raw = JSON.stringify(t.store.get(m.id));
  assert.ok(!raw.includes('secret1'));
});

test('waiting room: guest waits, host admits, guest polls and gets in', async () => {
  const m = await newMeeting({ waitingRoom: true });
  const hk = { 'x-host-key': m.hostKey };
  const w = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Late', lang: 'hi' });
  assert.equal(w.body.status, 'waiting');
  assert.ok(w.body.requestId);
  assert.equal(w.body.token, undefined);
  const poll1 = await t.api('POST', `/api/meetings/${m.id}/join`, { requestId: w.body.requestId });
  assert.equal(poll1.body.status, 'waiting');
  const st = await t.api('GET', `/api/meetings/${m.id}/host/state`, undefined, hk);
  assert.equal(st.body.pending.length, 1);
  assert.equal(st.body.pending[0].name, 'Late');
  await t.api('POST', `/api/meetings/${m.id}/host/admit`, { requestId: w.body.requestId, allow: true }, hk);
  const poll2 = await t.api('POST', `/api/meetings/${m.id}/join`, { requestId: w.body.requestId });
  assert.equal(poll2.body.status, 'ok');
  assert.equal(poll2.body.name, 'Late');
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { requestId: w.body.requestId })).status, 404);
  // host skips the waiting room
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Ravi', hostKey: m.hostKey })).body.status, 'ok');
});

test('waiting room: denied guests are told so', async () => {
  const m = await newMeeting({ waitingRoom: true });
  const w = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Nope' });
  await t.api('POST', `/api/meetings/${m.id}/host/admit`, { requestId: w.body.requestId, allow: false }, { 'x-host-key': m.hostKey });
  const r = await t.api('POST', `/api/meetings/${m.id}/join`, { requestId: w.body.requestId });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'denied');
});

test('host endpoints reject missing or wrong host keys', async () => {
  const m = await newMeeting();
  for (const [method, p] of [['GET', 'state'], ['POST', 'mute'], ['POST', 'remove'], ['POST', 'end'], ['POST', 'groups'], ['POST', 'breakout/open'], ['POST', 'settings']]) {
    const a = await t.api(method, `/api/meetings/${m.id}/host/${p}`, method === 'POST' ? {} : undefined);
    assert.equal(a.status, 403, p);
    const b = await t.api(method, `/api/meetings/${m.id}/host/${p}`, method === 'POST' ? {} : undefined, { 'x-host-key': 'wrong' });
    assert.equal(b.status, 403, p);
  }
});

test('lock stops new guests but not the host', async () => {
  const m = await newMeeting();
  const hk = { 'x-host-key': m.hostKey };
  await t.api('POST', `/api/meetings/${m.id}/host/settings`, { locked: true }, hk);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'G' })).body.error.code, 'locked');
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'H', hostKey: m.hostKey })).status, 200);
  await t.api('POST', `/api/meetings/${m.id}/host/settings`, { locked: false }, hk);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'G' })).status, 200);
});

test('ending a meeting blocks joins and tokens', async () => {
  const m = await newMeeting();
  const g = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'G' });
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/end`, {}, { 'x-host-key': m.hostKey })).status, 200);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Late' })).body.error.code, 'ended');
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/token`, {}, { authorization: `Bearer ${g.body.session}` })).status, 410);
});

test('token endpoint needs a valid session for the same meeting', async () => {
  const a = await newMeeting();
  const b = await newMeeting();
  const g = await t.api('POST', `/api/meetings/${a.id}/join`, { name: 'G' });
  const ok = await t.api('POST', `/api/meetings/${a.id}/token`, {}, { authorization: `Bearer ${g.body.session}` });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.room, a.id);
  assert.equal((await t.api('POST', `/api/meetings/${b.id}/token`, {}, { authorization: `Bearer ${g.body.session}` })).status, 401);
  assert.equal((await t.api('POST', `/api/meetings/${a.id}/token`, {})).status, 401);
  assert.equal((await t.api('POST', `/api/meetings/${a.id}/token`, {}, { authorization: 'Bearer abc.def.ghi' })).status, 401);
});

test('removed people cannot get new tokens', async () => {
  const m = await newMeeting();
  const g = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'Troll' });
  const hk = { 'x-host-key': m.hostKey };
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/remove`, { identity: g.body.identity }, hk)).status, 200);
  const r = await t.api('POST', `/api/meetings/${m.id}/token`, {}, { authorization: `Bearer ${g.body.session}` });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'removed');
  const h = await t.api('POST', `/api/meetings/${m.id}/join`, { name: 'H', hostKey: m.hostKey });
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/remove`, { identity: h.body.identity }, hk)).status, 400);
});

test('scheduled date is validated', async () => {
  const soon = new Date(Date.now() + 3600_000).toISOString();
  assert.equal((await t.api('POST', '/api/meetings', { scheduledFor: soon })).status, 201);
  assert.equal((await t.api('POST', '/api/meetings', { scheduledFor: 'tomorrow-ish' })).status, 400);
  assert.equal((await t.api('POST', '/api/meetings', { scheduledFor: '2001-01-01' })).status, 400);
});

test('groups: create, auto-assign, validation', async () => {
  const m = await newMeeting();
  const hk = { 'x-host-key': m.hostKey };
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 0 }, hk)).status, 400);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 11 }, hk)).status, 400);
  const r = await t.api('POST', `/api/meetings/${m.id}/host/groups`, { count: 3, names: ['Red', '', 'Blue 🔵'] }, hk);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.groups.map((g) => g.name), ['Red', 'Group 2', 'Blue 🔵']);
  assert.equal((await t.api('POST', `/api/meetings/${m.id}/host/breakout/open`, {}, { 'x-host-key': (await newMeeting()).hostKey })).status, 403);
  const empty = await newMeeting();
  assert.equal((await t.api('POST', `/api/meetings/${empty.id}/host/breakout/open`, {}, { 'x-host-key': empty.hostKey })).body.error.code, 'no_groups');
});

test('rate limiting kicks in for meeting creation', async () => {
  const r = await boot({ RATE_CREATE_PER_MIN: '5' });
  try {
    let last;
    for (let i = 0; i < 8; i++) last = await r.api('POST', '/api/meetings', {});
    assert.equal(last.status, 429);
    assert.ok(last.headers.get('retry-after'));
    assert.equal(last.body.error.code, 'rate_limited');
  } finally {
    await r.close();
  }
});

test('static pages: unknown paths 404, API 404 is JSON', async () => {
  assert.equal((await fetch(t.base + '/nope.txt')).status, 404);
  const r = await t.api('GET', '/api/nope');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'not_found');
});
