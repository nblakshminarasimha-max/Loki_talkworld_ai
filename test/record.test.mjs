// The host's meeting record: who joined/left, public chat, who messaged whom (never private text).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { boot } from './helpers.mjs';

async function setup(env = {}) {
  const s = await boot({ MEDIA_MODE: 'direct', ...env });
  const created = await s.api('POST', '/api/meetings', { title: 'Class', hostName: 'Hostess' });
  const id = created.body.id;
  const hostKey = created.body.hostKey;
  const hostH = { 'x-host-key': hostKey };
  const join = async (name, extra = {}) => (await s.api('POST', `/api/meetings/${id}/join`, { name, ...extra })).body;
  const host = await join('Hostess', { hostKey });
  const asha = await join('Asha');
  const ravi = await join('Ravi');
  const auth = (j) => ({ authorization: 'Bearer ' + j.session });
  const log = (j, body) => s.api('POST', `/api/meetings/${id}/log`, body, auth(j));
  const record = async () => (await s.api('GET', `/api/meetings/${id}/host/log`, undefined, hostH)).body;
  return { s, id, hostKey, hostH, host, asha, ravi, auth, log, record };
}

test('joins are recorded by the server with names and roles', async () => {
  const { s, record } = await setup();
  const r = await record();
  const joins = r.events.filter((e) => e.k === 'join');
  assert.deepEqual(joins.map((e) => [e.n, e.role]), [['Hostess', 'host'], ['Asha', 'guest'], ['Ravi', 'guest']]);
  assert.ok(joins.every((e) => typeof e.t === 'number' && e.id));
  await s.close();
});

test('public chat is recorded with the sender taken from the signed session (no spoofing)', async () => {
  const { s, asha, ravi, log, record } = await setup();
  const a = await log(asha, { type: 'chat', text: 'hello everyone 😀', n: 'Ravi', id: ravi.identity });
  assert.equal(a.status, 200);
  assert.equal(a.body.kept, true);
  const ev = (await record()).events.find((e) => e.k === 'chat');
  assert.equal(ev.n, 'Asha', 'name comes from the session, not from the request body');
  assert.equal(ev.id, asha.identity);
  assert.equal(ev.text, 'hello everyone 😀');
  await s.close();
});

test('private messages: only who -> whom is stored; the text is never accepted or stored', async () => {
  const { s, asha, ravi, log, record } = await setup();
  await log(asha, { type: 'dm', to: ravi.identity, len: 42, text: 'SECRET PRIVATE WORDS' });
  const r = await record();
  const dm = r.events.find((e) => e.k === 'dm');
  assert.equal(dm.n, 'Asha');
  assert.equal(dm.to, ravi.identity);
  assert.equal(dm.tn, 'Ravi');
  assert.equal(dm.len, 42);
  assert.ok(!JSON.stringify(r).includes('SECRET PRIVATE WORDS'), 'private text must not appear anywhere in the record');
  assert.equal('text' in dm, false);
  await s.close();
});

test('a person cannot record a private message to themselves or send a bad type', async () => {
  const { s, asha, log, record } = await setup();
  const self = await log(asha, { type: 'dm', to: asha.identity, len: 3 });
  assert.equal(self.body.kept, false);
  const bad = await log(asha, { type: 'explode' });
  assert.equal(bad.status, 400);
  assert.equal((await record()).events.filter((e) => e.k === 'dm').length, 0);
  await s.close();
});

test('leaving is recorded once (beacon with the session in the body works)', async () => {
  const { s, id, asha, log, record } = await setup();
  await log(asha, { type: 'leave' });
  const again = await s.api('POST', `/api/meetings/${id}/log`, { type: 'leave', session: asha.session });
  assert.equal(again.status, 200);
  assert.equal(again.body.kept, false, 'second leave is ignored');
  assert.equal((await record()).events.filter((e) => e.k === 'leave').length, 1);
  await s.close();
});

test('the record needs a valid session to write and the host key to read', async () => {
  const { s, id, asha, record } = await setup();
  assert.equal((await s.api('POST', `/api/meetings/${id}/log`, { type: 'chat', text: 'x' })).status, 401);
  assert.equal((await s.api('POST', `/api/meetings/${id}/log`, { type: 'chat', text: 'x' }, { authorization: 'Bearer nonsense' })).status, 401);
  assert.equal((await s.api('GET', `/api/meetings/${id}/host/log`)).status, 403);
  assert.equal((await s.api('GET', `/api/meetings/${id}/host/log`, undefined, { 'x-host-key': 'wrong' })).status, 403);
  assert.equal((await s.api('GET', `/api/meetings/${id}/host/log`, undefined, { authorization: 'Bearer ' + asha.session })).status, 403, 'a guest cannot read the record');
  assert.ok(Array.isArray((await record()).events));
  await s.close();
});

test('a session from another meeting cannot write here', async () => {
  const { s, id } = await setup();
  const other = (await s.api('POST', '/api/meetings', { title: 'Other', hostName: 'X' })).body;
  const j = (await s.api('POST', `/api/meetings/${other.id}/join`, { name: 'Zed' })).body;
  const r = await s.api('POST', `/api/meetings/${id}/log`, { type: 'chat', text: 'sneaky' }, { authorization: 'Bearer ' + j.session });
  assert.equal(r.status, 401);
  await s.close();
});

test('text is cleaned and clamped; very long chats do not grow without limit', async () => {
  const { s, asha, log, record } = await setup();
  await log(asha, { type: 'chat', text: 'a\u0000b‮c' + 'x'.repeat(2000) });
  const ev = (await record()).events.find((e) => e.k === 'chat');
  assert.ok(ev.text.length <= 500);
  assert.ok(!/[\u0000‮]/.test(ev.text));
  await s.close();
});

test('everyone is told: the meeting info says a record is kept and who may record video', async () => {
  const { s, id } = await setup();
  const info = (await s.api('GET', `/api/meetings/${id}`)).body;
  assert.equal(info.keepLog, true);
  assert.equal(info.recordPolicy, 'host');
  await s.close();
});

test('host can switch the record off (nothing more is stored) and allow guests to record', async () => {
  const { s, id, hostH, asha, log, record } = await setup();
  const set = await s.api('POST', `/api/meetings/${id}/host/settings`, { keepLog: false, recordPolicy: 'everyone' }, hostH);
  assert.equal(set.body.keepLog, false);
  assert.equal(set.body.recordPolicy, 'everyone');
  const before = (await record()).events.length;
  const w = await log(asha, { type: 'chat', text: 'not stored' });
  assert.equal(w.body.kept, false);
  assert.equal((await record()).events.length, before);
  assert.equal((await s.api('GET', `/api/meetings/${id}`)).body.keepLog, false);
  assert.equal((await s.api('GET', `/api/meetings/${id}`)).body.recordPolicy, 'everyone');
  // bad values are ignored
  const bad = await s.api('POST', `/api/meetings/${id}/host/settings`, { recordPolicy: 'chaos', keepLog: 'yes' }, hostH);
  assert.equal(bad.body.recordPolicy, 'everyone');
  assert.equal(bad.body.keepLog, false);
  await s.close();
});

test('changing the policy tells people in the room straight away', async () => {
  const sent = [];
  const { s, id, hostH } = await setup();
  const orig = s.adapter.sendCtl.bind(s.adapter);
  s.adapter.sendCtl = async (room, identity, msg) => { sent.push({ room, identity, msg }); return orig(room, identity, msg); };
  await s.api('POST', `/api/meetings/${id}/host/settings`, { recordPolicy: 'everyone' }, hostH);
  const p = sent.find((x) => x.msg.type === 'policy');
  assert.ok(p, 'a policy message was sent');
  assert.equal(p.msg.recordPolicy, 'everyone');
  assert.equal(p.identity, null, 'sent to everybody in the room');
  await s.close();
});

test('group start and the end of the meeting are noted', async () => {
  const { s, id, hostH, record } = await setup();
  await s.api('POST', `/api/meetings/${id}/host/groups`, { count: 2 }, hostH);
  await s.api('POST', `/api/meetings/${id}/host/breakout/open`, {}, hostH);
  await s.api('POST', `/api/meetings/${id}/host/end`, {}, hostH);
  const r = await record();
  assert.ok(r.events.some((e) => e.k === 'note' && /ended/i.test(e.text)));
  await s.close();
});

test('the record survives a server restart (saved next to the meetings file)', async () => {
  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'twrec-'));
  const { loadConfig } = await import('../server/config.js');
  const { startServer } = await import('../server/index.js');
  const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: dir, MEDIA_MODE: 'direct', RATE_CREATE_PER_MIN: '1000' });
  let s = await startServer(cfg, { persist: true });
  let base = `http://127.0.0.1:${s.port}`;
  const post = (url, body, h = {}) => fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) }).then((r) => r.json());
  const created = await post('/api/meetings', { title: 'Keep', hostName: 'H' });
  const j = await post(`/api/meetings/${created.id}/join`, { name: 'Asha' });
  await post(`/api/meetings/${created.id}/log`, { type: 'chat', text: 'remember me' }, { authorization: 'Bearer ' + j.session });
  await s.close();
  s = await startServer(cfg, { persist: true });
  base = `http://127.0.0.1:${s.port}`;
  const r = await fetch(`${base}/api/meetings/${created.id}/host/log`, { headers: { 'x-host-key': created.hostKey } }).then((x) => x.json());
  assert.ok(r.events.some((e) => e.k === 'chat' && e.text === 'remember me'));
  assert.ok(r.events.some((e) => e.k === 'join' && e.n === 'Asha'));
  await s.close();
});

test('records of expired or ended meetings are removed from the disk as well', async () => {
  const { MeetingStore } = await import('../server/store.js');
  const os = await import('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'twexp-'));
  const file = path.join(dir, 'meetings.json');
  const store = new MeetingStore({ file, ttlMs: 1000 });
  const old = store.create({ id: 'TW-OLD111', title: 'Old', hostName: 'H', hostKeyHash: 'x', createdAt: Date.now() - 5000 });
  const fresh = store.create({ id: 'TW-NEW222', title: 'New', hostName: 'H', hostKeyHash: 'y', createdAt: Date.now() });
  store.addLog(old, { k: 'chat', id: 'a', n: 'A', text: 'old words' });
  store.addLog(fresh, { k: 'chat', id: 'b', n: 'B', text: 'new words' });
  store.flushLog();
  let disk = fs.readFileSync(`${file}.log.json`, 'utf8');
  assert.ok(disk.includes('old words') && disk.includes('new words'));
  store.cleanup();
  store.flushLog();
  disk = fs.readFileSync(`${file}.log.json`, 'utf8');
  assert.ok(!disk.includes('old words'), 'the expired meeting record is gone');
  assert.ok(disk.includes('new words'));
  store.close?.();
});
